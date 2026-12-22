const r = require('express').Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('../db');
const { wrap, fail, GROUPES } = require('../middleware/auth');

const session = (id, role, nom) => ({
  token: jwt.sign({ id, role, nom }, process.env.JWT_SECRET, { expiresIn: '8h' }), role, nom,
});

function verifier(b, champs) {
  for (const k of champs) if (!b[k]) fail(400, `Champ obligatoire : ${k}`);
  if (b.mot_de_passe.length < 6) fail(400, 'Mot de passe : 6 caractères minimum');
}

r.post('/register', wrap(async (req, res) => {
  const b = req.body;
  verifier(b, ['nom', 'prenom', 'email', 'mot_de_passe', 'date_naissance', 'sexe']);
  if (b.groupe_sanguin && !GROUPES.includes(b.groupe_sanguin)) fail(400, 'Groupe sanguin invalide');
  const [ins] = await db.query('INSERT INTO donneur SET ?', {
    nom: b.nom, prenom: b.prenom, email: b.email,
    mot_de_passe: await bcrypt.hash(b.mot_de_passe, 10),
    telephone: b.telephone || null, adresse: b.adresse || null,
    date_naissance: b.date_naissance, sexe: b.sexe, poids: b.poids || null,
    groupe_sanguin: b.groupe_sanguin || null,
    statut_groupe: b.groupe_sanguin ? 'declare' : 'inconnu',
  });
  res.status(201).json(session(ins.insertId, 'donneur', `${b.prenom} ${b.nom}`));
}));

r.post('/register-hopital', wrap(async (req, res) => {
  const b = req.body;
  verifier(b, ['nom', 'ville', 'email', 'mot_de_passe']);
  await db.query('INSERT INTO hopital SET ?', {
    nom: b.nom, type_hopital: b.type_hopital || 'hopital', ville: b.ville,
    adresse: b.adresse || null, telephone: b.telephone || null,
    latitude: b.latitude || null, longitude: b.longitude || null,
    email: b.email, mot_de_passe: await bcrypt.hash(b.mot_de_passe, 10),
  });
  res.status(201).json({ message: "Demande envoyée, en attente de validation par l'administrateur" });
}));

r.post('/login', wrap(async (req, res) => {
  const { email, mot_de_passe, role } = req.body;
  if (!['donneur', 'hopital', 'admin'].includes(role)) fail(400, 'Rôle invalide');
  const [[u]] = await db.query('SELECT * FROM ?? WHERE email=?', [role, email]);
  if (!u || !(await bcrypt.compare(mot_de_passe || '', u.mot_de_passe))) fail(401, 'Email ou mot de passe incorrect');
  if (role === 'hopital' && !u.valide) fail(403, "Compte en attente de validation");
  res.json(session(u['id_' + role], role, role === 'donneur' ? `${u.prenom} ${u.nom}` : u.nom));
}));

module.exports = r;