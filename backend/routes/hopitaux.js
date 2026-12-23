// Pages publiques, campagnes des hôpitaux, administration
const r = require('express').Router();
const db = require('../db');
const { auth, wrap, fail, GROUPES } = require('../middleware/auth');

// Renvoie directement le résultat d'un SELECT
const liste = (sql, params = () => []) => wrap(async (req, res) => {
  const [rows] = await db.query(sql, params(req));
  res.json(rows);
});

r.get('/hopitaux', liste(`SELECT id_hopital, nom, type_hopital, adresse, ville, latitude, longitude, telephone
  FROM hopital WHERE valide=1 ORDER BY ville, nom`));

r.get('/campagnes', liste(`SELECT c.*, h.nom AS hopital, h.ville FROM campagne_don c JOIN hopital h USING (id_hopital)
  WHERE c.statut_publication='publiee' AND c.date_fin >= CURDATE() ORDER BY c.date_debut`));

r.get('/hopital/campagnes', auth('hopital'),
  liste('SELECT * FROM campagne_don WHERE id_hopital=? ORDER BY date_debut DESC', (req) => [req.user.id]));

r.post('/hopital/campagnes', auth('hopital'), wrap(async (req, res) => {
  const b = req.body;
  if (!b.titre || !b.date_debut || !b.date_fin || !b.lieu) fail(400, 'Titre, dates et lieu obligatoires');
  if (b.date_fin < b.date_debut) fail(400, 'La date de fin précède la date de début');
  if (b.groupe_sanguin_recherche && !GROUPES.includes(b.groupe_sanguin_recherche)) fail(400, 'Groupe invalide');
  await db.query('INSERT INTO campagne_don SET ?', {
    titre: b.titre, description: b.description || null, date_debut: b.date_debut, date_fin: b.date_fin,
    lieu: b.lieu, groupe_sanguin_recherche: b.groupe_sanguin_recherche || null, id_hopital: req.user.id,
  });
  res.status(201).json({ message: 'Campagne envoyée pour validation' });
}));

r.get('/admin/hopitaux', auth('admin'),
  liste('SELECT id_hopital, nom, type_hopital, ville, email, telephone, valide FROM hopital ORDER BY valide, nom'));

r.put('/admin/hopitaux/:id/valider', auth('admin'), wrap(async (req, res) => {
  const [u] = await db.query('UPDATE hopital SET valide=1, id_admin=? WHERE id_hopital=?', [req.user.id, req.params.id]);
  if (!u.affectedRows) fail(404, 'Hôpital introuvable');
  res.json({ message: 'Hôpital validé' });
}));

r.get('/admin/campagnes', auth('admin'),
  liste(`SELECT c.*, h.nom AS hopital FROM campagne_don c JOIN hopital h USING (id_hopital) ORDER BY c.date_debut DESC`));

r.put('/admin/campagnes/:id', auth('admin'), wrap(async (req, res) => {
  const { decision } = req.body;
  if (!['publiee', 'refusee'].includes(decision)) fail(400, 'Décision invalide');
  const [[c]] = await db.query('SELECT * FROM campagne_don WHERE id_campagne=?', [req.params.id]);
  if (!c) fail(404, 'Campagne introuvable');
  await db.query('UPDATE campagne_don SET statut_publication=? WHERE id_campagne=?', [decision, c.id_campagne]);
  if (decision === 'publiee') {
    const g = c.groupe_sanguin_recherche;
    // Notifie les donneurs du groupe recherché ou dont le groupe n'est pas vérifié
    await db.query(`INSERT INTO notification (message, type, id_donneur)
      SELECT ?, 'campagne', id_donneur FROM donneur
      WHERE ? IS NULL OR statut_groupe <> 'verifie' OR groupe_sanguin = ?`,
      [`Nouvelle campagne : ${c.titre} (${c.lieu})`.slice(0, 255), g, g]);
  }
  res.json({ message: 'Décision enregistrée' });
}));

r.get('/admin/stats', auth('admin'), wrap(async (req, res) => {
  const q = async (sql) => (await db.query(sql))[0];
  const [totaux] = await q(`SELECT (SELECT COUNT(*) FROM donneur) AS donneurs,
    (SELECT COUNT(*) FROM hopital WHERE valide=1) AS hopitaux,
    (SELECT COUNT(*) FROM don WHERE statut='valide') AS dons_valides`);
  res.json({
    totaux,
    dons: await q(`SELECT DATE_FORMAT(date_don,'%Y-%m') AS mois, COUNT(*) AS total FROM don
      WHERE statut <> 'rejete' GROUP BY mois ORDER BY mois DESC LIMIT 12`),
    stock: await q('SELECT groupe_sanguin, SUM(quantite_disponible) AS total FROM stock_sang GROUP BY groupe_sanguin'),
    demandes: await q('SELECT urgence, COUNT(*) AS total FROM demande_sang GROUP BY urgence'),
  });
}));

module.exports = r;
