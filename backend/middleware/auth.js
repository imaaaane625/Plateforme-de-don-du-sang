const jwt = require('jsonwebtoken');
const db = require('../db');

const GROUPES = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];

// Protège une route : auth() = connecté, auth('hopital') = rôle précis
const auth = (...roles) => (req, res, next) => {
  const token = (req.headers.authorization || '').replace('Bearer ', '');
  try {
    const u = jwt.verify(token, process.env.JWT_SECRET);
    if (roles.length && !roles.includes(u.role)) return res.status(403).json({ erreur: 'Accès refusé pour ce rôle' });
    req.user = u;
    next();
  } catch {
    res.status(401).json({ erreur: 'Connexion requise' });
  }
};

const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);
const fail = (status, erreur, extra = {}) => { throw { status, erreur, ...extra }; };
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
const today = () => new Date().toISOString().slice(0, 10);

// Exécute fn(connexion) dans une transaction : tout réussit ou tout est annulé
async function tx(fn) {
  const c = await db.getConnection();
  try {
    await c.beginTransaction();
    const r = await fn(c);
    await c.commit();
    return r;
  } catch (e) {
    await c.rollback();
    throw e;
  } finally {
    c.release();
  }
}

module.exports = { auth, wrap, fail, clean, tx, today, GROUPES };