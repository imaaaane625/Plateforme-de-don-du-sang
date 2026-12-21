// Point d'entrée du serveur
require('dotenv').config();
const path = require('path');
const express = require('express');

if (!process.env.JWT_SECRET) {
  console.error('JWT_SECRET manquant : vérifiez le fichier .env');
  process.exit(1);
}

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, '..', 'public'))); // le frontend

app.use('/api/auth', require('./routes/auth'));
app.use('/api/donneur', require('./routes/donneur'));
app.use('/api/hopital', require('./routes/hopital'));
app.use('/api', require('./routes/hopitaux'));
app.use('/api', (req, res) => res.status(404).json({ erreur: 'Route introuvable' }));

// Gestion des erreurs
app.use((e, req, res, next) => {
  if (e.code === 'ER_DUP_ENTRY') return res.status(409).json({ erreur: 'Cet enregistrement existe déjà' });
  if (!e.status) console.error(e);
  const { status, ...corps } = e;
  res.status(status || 500).json(status ? corps : { erreur: 'Erreur serveur' });
});

const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`Site disponible sur http://localhost:${port}`));
