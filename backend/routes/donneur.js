// Espace donneur
const r = require('express').Router();
const db = require('../db');
const { auth, wrap, fail, GROUPES } = require('../middleware/auth');

r.use(auth('donneur'));

// Règles indicatives : 18-65 ans, 50 kg, 3 mois (H) ou 4 mois (F) entre deux dons
async function eligibilite(id) {
  const [[d]] = await db.query('SELECT date_naissance, sexe, poids FROM donneur WHERE id_donneur=?', [id]);
  const [[l]] = await db.query("SELECT MAX(date_don) AS dernier FROM don WHERE id_donneur=? AND statut <> 'rejete'", [id]);
  const raisons = [];
  const maintenant = new Date();
  const age = Math.floor((maintenant - new Date(d.date_naissance)) / 31557600000);
  if (age < 18 || age > 65) raisons.push('Âge : entre 18 et 65 ans');
  if (!d.poids || Number(d.poids) < 50) raisons.push('Poids : 50 kg minimum');
  if (l.dernier) {
    const prochain = new Date(l.dernier);
    prochain.setMonth(prochain.getMonth() + (d.sexe === 'H' ? 3 : 4));
    if (prochain > maintenant) raisons.push(`Prochain don possible le ${prochain.toISOString().slice(0, 10)}`);
  }
  return { eligible: raisons.length === 0, raisons };
}

const mesLignes = (sql) => wrap(async (req, res) => {
  const [rows] = await db.query(sql, [req.user.id]);
  res.json(rows);
});

r.get('/profil', wrap(async (req, res) => {
  const [[p]] = await db.query(`SELECT nom, prenom, telephone, email, adresse, date_naissance, sexe, poids,
    groupe_sanguin, statut_groupe FROM donneur WHERE id_donneur=?`, [req.user.id]);
  res.json({ ...p, eligibilite: await eligibilite(req.user.id) });
}));

r.put('/profil', wrap(async (req, res) => {
  const { telephone, adresse, poids, groupe_sanguin } = req.body;
  if (groupe_sanguin && !GROUPES.includes(groupe_sanguin)) fail(400, 'Groupe invalide');
  await db.query(`UPDATE donneur SET telephone=COALESCE(?, telephone), adresse=COALESCE(?, adresse),
    poids=COALESCE(?, poids) WHERE id_donneur=?`,
    [telephone ?? null, adresse ?? null, poids || null, req.user.id]);
  // Un groupe vérifié par un hôpital n'est plus modifiable
  if (groupe_sanguin) {
    await db.query(`UPDATE donneur SET groupe_sanguin=?, statut_groupe='declare'
      WHERE id_donneur=? AND statut_groupe <> 'verifie'`, [groupe_sanguin, req.user.id]);
  }
  res.json({ message: 'Profil mis à jour' });
}));

r.get('/rdv', mesLignes(`SELECT r.*, h.nom AS hopital, h.ville FROM rendez_vous r JOIN hopital h USING (id_hopital)
  WHERE r.id_donneur=? ORDER BY r.date_rendez_vous DESC`));

r.post('/rdv', wrap(async (req, res) => {
  const { id_hopital, date_rendez_vous, heure_rendez_vous } = req.body;
  if (!id_hopital || !date_rendez_vous || !heure_rendez_vous) fail(400, 'Hôpital, date et heure obligatoires');
  if (new Date(`${date_rendez_vous}T${heure_rendez_vous}`) <= new Date()) fail(400, 'Choisissez une date future');
  const el = await eligibilite(req.user.id);
  if (!el.eligible) fail(403, 'Vous n’êtes pas éligible', { raisons: el.raisons });
  const [[h]] = await db.query('SELECT 1 FROM hopital WHERE id_hopital=? AND valide=1', [id_hopital]);
  if (!h) fail(404, 'Hôpital introuvable');
  const [[moi]] = await db.query("SELECT COUNT(*) AS n FROM rendez_vous WHERE id_donneur=? AND statut='planifie'", [req.user.id]);
  if (moi.n) fail(409, 'Vous avez déjà un rendez-vous planifié');
  const [[creneau]] = await db.query(`SELECT COUNT(*) AS n FROM rendez_vous WHERE id_hopital=?
    AND date_rendez_vous=? AND heure_rendez_vous=? AND statut='planifie'`,
    [id_hopital, date_rendez_vous, heure_rendez_vous]);
  if (creneau.n >= 3) fail(409, 'Créneau complet');
  await db.query('INSERT INTO rendez_vous SET ?', { date_rendez_vous, heure_rendez_vous, id_hopital, id_donneur: req.user.id });
  res.status(201).json({ message: 'Rendez-vous réservé' });
}));

r.put('/rdv/:id/annuler', wrap(async (req, res) => {
  const [u] = await db.query(`UPDATE rendez_vous SET statut='annule'
    WHERE id_rendez_vous=? AND id_donneur=? AND statut='planifie'`, [req.params.id, req.user.id]);
  if (!u.affectedRows) fail(404, 'Rendez-vous introuvable');
  res.json({ message: 'Rendez-vous annulé' });
}));

r.get('/campagnes', mesLignes(`SELECT c.*, h.nom AS hopital, p.id_participation IS NOT NULL AS inscrit
  FROM campagne_don c JOIN hopital h USING (id_hopital)
  LEFT JOIN participation p ON p.id_campagne=c.id_campagne AND p.id_donneur=?
  WHERE c.statut_publication='publiee' AND c.date_fin >= CURDATE() ORDER BY c.date_debut`));

r.post('/campagnes/:id/participer', wrap(async (req, res) => {
  const [[c]] = await db.query("SELECT 1 FROM campagne_don WHERE id_campagne=? AND statut_publication='publiee'", [req.params.id]);
  if (!c) fail(404, 'Campagne introuvable');
  await db.query('INSERT INTO participation SET ?', { id_donneur: req.user.id, id_campagne: req.params.id });
  res.status(201).json({ message: 'Inscription enregistrée' });
}));

r.delete('/campagnes/:id/participer', wrap(async (req, res) => {
  await db.query('DELETE FROM participation WHERE id_donneur=? AND id_campagne=?', [req.user.id, req.params.id]);
  res.json({ message: 'Inscription annulée' });
}));

r.get('/historique', mesLignes(`SELECT d.date_don, d.volume, d.statut, h.nom AS hopital,
  a.statut AS analyse_statut, a.groupe_sanguin_constate
  FROM don d JOIN hopital h USING (id_hopital) LEFT JOIN analyse a USING (id_don)
  WHERE d.id_donneur=? ORDER BY d.date_don DESC`));

r.get('/notifications', mesLignes('SELECT * FROM notification WHERE id_donneur=? ORDER BY date_envoi DESC'));

r.put('/notifications/:id/lu', wrap(async (req, res) => {
  await db.query('UPDATE notification SET lu=1 WHERE id_notification=? AND id_donneur=?', [req.params.id, req.user.id]);
  res.json({ message: 'Notification lue' });
}));

module.exports = r;
