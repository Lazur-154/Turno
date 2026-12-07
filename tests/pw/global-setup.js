// Pred testami: kontrola .env.test (nikdy produkcia), migracie su uz v turno-test, seed 3 firiem.
const { loadEnv } = require('../lib/env');
const { seed } = require('../seed');
module.exports = async () => {
  loadEnv();                       // vyhodi chybu, ak .env.test chyba alebo ukazuje na produkciu
  const all = await seed();
  console.log(`seed: ${all.firmy.length} firmy, ${all.ucty.length} uctov`);
};
