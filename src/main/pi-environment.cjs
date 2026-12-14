'use strict';
const fs = require('node:fs');
const path = require('node:path');
function configurePiEnvironment(dataDir) {
  process.env.PI_CODING_AGENT_DIR = path.join(dataDir, 'pi', 'runtime');
  process.env.PI_OFFLINE = '1';
  const packaged = [process.resourcesPath && path.join(process.resourcesPath, 'pi-bin'), path.join(__dirname, '../../../pi-bin')].find(p => p && fs.existsSync(p));
  const bundled = packaged || path.join(__dirname, '../../resources/pi-bin', process.platform + '-' + process.arch);
  if (fs.existsSync(bundled) && !process.env.PATH?.split(path.delimiter).includes(bundled)) process.env.PATH = bundled + path.delimiter + (process.env.PATH || '');
}
module.exports = { configurePiEnvironment };
