// Espace hôpital : dons, analyses, stock, demandes
const r = require('express').Router();
const db = require('../db');
const { auth, wrap, fail, tx, today, GROUPES } = require('../middleware/auth');

r.use(auth('hopital'));

const ajouterAuStock = (c, id_hopital, groupe, qte) => c.query(
  `INSERT INTO stock_sang (groupe_sanguin, quantite_disponible, date_mise_a_jour, id_hopital)
   VALUES (?, ?, CURDATE(), ?)
   ON DUPLICATE KEY UPDATE quantite_disponible = quantite_disponible + ?, date_mise_a_jour = CURDATE()`,
  [groupe, qte, id_hopital, qte]);

r.get('/rdv', wrap(async (req, res) => {
  const [rows] = await db.query(`SELECT r.id_rendez_vous, r.heure_rendez_vous, d.nom, d.prenom, d.telephone,
    d.groupe_sanguin, d.statut_groupe FROM rendez_vous r JOIN donneur d USING (id_donneur)
    WHERE r.id_hopital=? AND r.date_rendez_vous=? AND r.statut='planifie' ORDER BY r.heure_rendez_vous`,
    [req.user.id, req.query.date || today()]);
  res.json(rows);
}));

// Transaction 1 : créer le don, clôturer le rendez-vous, ouvrir l'analyse
r.post('/rdv/:id/don', wrap(async (req, res) => {
  await tx(async (c) => {
    const [[rdv]] = await c.query('SELECT * FROM rendez_vous WHERE id_rendez_vous=? AND id_hopital=? FOR UPDATE',
      [req.params.id, req.user.id]);
    if (!rdv || rdv.statut !== 'planifie') fail(409, 'Rendez-vous indisponible');
    const [don] = await c.query('INSERT INTO don SET ?', {
      date_don: today(), id_donneur: rdv.id_donneur, id_hopital: req.user.id, id_rendez_vous: rdv.id_rendez_vous,
    });
    await c.query("UPDATE rendez_vous SET statut='effectue' WHERE id_rendez_vous=?", [rdv.id_rendez_vous]);
    await c.query('INSERT INTO analyse SET ?', { date_analyse: today(), id_don: don.insertId });
  });
  res.status(201).json({ message: 'Don enregistré, analyse en attente' });
}));

r.get('/analyses', wrap(async (req, res) => {
  const [rows] = await db.query(`SELECT a.id_analyse, d.date_don, p.nom, p.prenom, p.groupe_sanguin, p.statut_groupe
    FROM analyse a JOIN don d USING (id_don) JOIN donneur p USING (id_donneur)
    WHERE d.id_hopital=? AND a.statut='en_attente' ORDER BY d.date_don`, [req.user.id]);
  res.json(rows);
}));

// Transaction 2 : analyse, groupe vérifié, don, stock, notification
r.put('/analyses/:id/valider', wrap(async (req, res) => {
  const { groupe_sanguin_constate: groupe, statut } = req.body;
  if (!GROUPES.includes(groupe)) fail(400, 'Groupe sanguin invalide');
  if (!['conforme', 'non_conforme'].includes(statut)) fail(400, 'Résultat invalide');
  await tx(async (c) => {
    const [[a]] = await c.query(`SELECT a.*, d.id_donneur FROM analyse a JOIN don d USING (id_don)
      WHERE a.id_analyse=? AND d.id_hopital=? FOR UPDATE`, [req.params.id, req.user.id]);
    if (!a || a.statut !== 'en_attente') fail(409, 'Analyse indisponible');
    await c.query('UPDATE analyse SET groupe_sanguin_constate=?, statut=?, date_analyse=CURDATE() WHERE id_analyse=?',
      [groupe, statut, a.id_analyse]);
    await c.query('UPDATE don SET statut=? WHERE id_don=?', [statut === 'conforme' ? 'valide' : 'rejete', a.id_don]);
    await c.query("UPDATE donneur SET groupe_sanguin=?, statut_groupe='verifie' WHERE id_donneur=?", [groupe, a.id_donneur]);
    if (statut === 'conforme') await ajouterAuStock(c, req.user.id, groupe, 1);
    await c.query('INSERT INTO notification SET ?', {
      id_donneur: a.id_donneur, type: 'analyse',
      message: `Analyse terminée : votre groupe sanguin est ${groupe} (vérifié).`,
    });
  });
  res.json({ message: 'Analyse validée' });
}));

r.get('/stock', wrap(async (req, res) => {
  const [rows] = await db.query('SELECT groupe_sanguin, quantite_disponible, date_mise_a_jour FROM stock_sang WHERE id_hopital=?',
    [req.user.id]);
  res.json(GROUPES.map((g) => rows.find((s) => s.groupe_sanguin === g)
    || { groupe_sanguin: g, quantite_disponible: 0 }));
}));

r.post('/demandes', wrap(async (req, res) => {
  const { groupe_sanguin, quantite_demandee, urgence = 'normal' } = req.body;
  if (!GROUPES.includes(groupe_sanguin)) fail(400, 'Groupe invalide');
  if (!(Number(quantite_demandee) > 0)) fail(400, 'Quantité invalide');
  if (!['normal', 'urgent', 'critique'].includes(urgence)) fail(400, 'Urgence invalide');
  await db.query('INSERT INTO demande_sang SET ?',
    { groupe_sanguin, quantite_demandee: Number(quantite_demandee), urgence, id_hopital_demandeur: req.user.id });
  res.status(201).json({ message: 'Demande publiée' });
}));

r.get('/demandes/envoyees', wrap(async (req, res) => {
  const [rows] = await db.query(`SELECT d.*, h.nom AS fournisseur FROM demande_sang d
    LEFT JOIN hopital h ON h.id_hopital=d.id_hopital_fournisseur
    WHERE d.id_hopital_demandeur=? ORDER BY d.date_demande DESC`, [req.user.id]);
  res.json(rows);
}));

r.get('/demandes/recues', wrap(async (req, res) => {
  const [rows] = await db.query(`SELECT d.*, h.nom AS demandeur, h.ville,
    COALESCE(s.quantite_disponible, 0) AS mon_stock
    FROM demande_sang d JOIN hopital h ON h.id_hopital=d.id_hopital_demandeur
    LEFT JOIN stock_sang s ON s.id_hopital=? AND s.groupe_sanguin=d.groupe_sanguin
    WHERE d.statut='en_attente' AND d.id_hopital_demandeur <> ?
    ORDER BY FIELD(d.urgence,'critique','urgent','normal'), d.date_demande`, [req.user.id, req.user.id]);
  res.json(rows);
}));

// Transaction 3 : transfert de stock, jamais négatif
r.put('/demandes/:id/accepter', wrap(async (req, res) => {
  await tx(async (c) => {
    const [[d]] = await c.query('SELECT * FROM demande_sang WHERE id_demande=? FOR UPDATE', [req.params.id]);
    if (!d || d.statut !== 'en_attente' || d.id_hopital_demandeur === req.user.id) fail(409, 'Demande indisponible');
    const [retrait] = await c.query(`UPDATE stock_sang SET quantite_disponible = quantite_disponible - ?,
      date_mise_a_jour = CURDATE() WHERE id_hopital=? AND groupe_sanguin=? AND quantite_disponible >= ?`,
      [d.quantite_demandee, req.user.id, d.groupe_sanguin, d.quantite_demandee]);
    if (!retrait.affectedRows) fail(409, 'Stock insuffisant');
    await ajouterAuStock(c, d.id_hopital_demandeur, d.groupe_sanguin, d.quantite_demandee);
    await c.query("UPDATE demande_sang SET statut='livree', id_hopital_fournisseur=? WHERE id_demande=?",
      [req.user.id, d.id_demande]);
  });
  res.json({ message: 'Stock transféré' });
}));

r.put('/demandes/:id/annuler', wrap(async (req, res) => {
  const [u] = await db.query(`UPDATE demande_sang SET statut='annulee'
    WHERE id_demande=? AND id_hopital_demandeur=? AND statut='en_attente'`, [req.params.id, req.user.id]);
  if (!u.affectedRows) fail(404, 'Demande introuvable');
  res.json({ message: 'Demande annulée' });
}));

module.exports = r;
