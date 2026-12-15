const path = require('path');
const { deployAndTest } = require('../../utils');

describe(`${__dirname.split(path.sep).pop()}`, () => {
  it('builds Go routes from source and deploys them beside Node.js routes', async () => {
    await deployAndTest(__dirname);
  });
});
