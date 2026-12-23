// Données de démonstration : npm run seed
const bcrypt = require('bcryptjs');
const db = require('./db');

const ajouter = async (table, ligne) => (await db.query('INSERT INTO ?? SET ?', [table, ligne]))[0].insertId;
const h = (mdp) => bcrypt.hashSync(mdp, 10);

(async () => {
  const [deja] = await db.query("SELECT 1 FROM hopital WHERE email='ibnsina@donsang.ma'");
  if (deja.length) { console.log('Données déjà présentes.'); process.exit(0); }

  const id_hopital = await ajouter('hopital', { nom: 'CHU Ibn Sina', ville: 'Rabat',
    email: 'ibnsina@donsang.ma', mot_de_passe: h('Hopital1234'), valide: 1 });

  const commun = { mot_de_passe: h('Donneur1234') };
  await ajouter('donneur', { ...commun, nom: 'Alaoui', prenom: 'Sara', email: 'sara@donsang.ma',
    date_naissance: '2000-05-12', sexe: 'F', poids: 62, groupe_sanguin: 'O-', statut_groupe: 'verifie' });
  await ajouter('donneur', { ...commun, nom: 'Bennani', prenom: 'Karim', email: 'karim@donsang.ma',
    date_naissance: '1998-09-03', sexe: 'H', poids: 75 });

  for (const [groupe_sanguin, quantite_disponible] of [['O-', 6], ['A+', 8], ['B+', 3]]) {
    await ajouter('stock_sang', { groupe_sanguin, quantite_disponible, date_mise_a_jour: new Date(), id_hopital });
  }

  await ajouter('campagne_don', { titre: 'Collecte universitaire', lieu: 'Campus, Rabat',
    date_debut: new Date(), date_fin: new Date(Date.now() + 30 * 864e5),
    statut_publication: 'publiee', id_hopital });

  console.log('Données ajoutées.');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
