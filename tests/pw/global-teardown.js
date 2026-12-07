const { cleanup } = require('../cleanup');
module.exports = async () => { if (!process.env.NECHAJ_DATA) await cleanup(undefined, { quiet: true }); };
