const { version } = require('../package.json');

module.exports = {
  extends: './electron-builder.yml',
  directories: { output: 'release-test' },
  extraMetadata: { version: `${version}-test` },
};
