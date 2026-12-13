// Mocha root hooks: run before/after EVERY test in every spec file.
//
// The database code reads and writes ./dataBase.json relative to the current
// working directory. Without this, any test that plays a game (for example a
// blackjack round where the fake player wins) saves fake users like "player-1"
// into the real dataBase.json. Each test runs in its own empty temp folder, so
// the real database is never touched.
const fs = require('fs');
const os = require('os');
const path = require('path');

const realDir = process.cwd();
let tempDir;

exports.mochaHooks = {
  beforeEach() {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memebot-test-'));
    process.chdir(tempDir);
  },

  afterEach() {
    process.chdir(realDir);
    fs.rmSync(tempDir, { recursive: true, force: true });
  },
};
