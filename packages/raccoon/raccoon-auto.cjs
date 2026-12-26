'use strict';
const { spawn } = require('node:child_process');
const path = require('node:path');
const { createInterface } = require('node:readline');
const fs = require('node:fs');
const ticket = path.join(require('node:os').tmpdir(), 'ca-raccoon-window.json');

function duration(value = '7200') {
  if (!/^[1-9][0-9]{1,4}$/.test(String(value)) || Number(value) < 60 || Number(value) > 14400)
    throw Error('Monitoring budget must be 60-14400 seconds');
  return Number(value);
}
async function automaticWindow(dispatch, launch = spawn, seconds) {
  if (fs.existsSync(ticket)) throw Error('Another temporary window exists. No restart attempted.');
  const child = launch(
    'python',
    [
      '-I',
      '-B',
      path.join(__dirname, 'native-window.py'),
      '--approved-auto-restart',
      '--seconds',
      String(duration(seconds)),
    ],
    {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: require('./environment.cjs')(),
    },
  );
  let restored = false,
    trayActivated = false,
    ready = false,
    issue = '';
  child.stdin.on('error', () => {});
  child.stderr.on('data', (data) => {
    issue = (issue + data.toString()).slice(-600);
    if (issue.includes('Temporary client still open.')) {
      console.error(JSON.stringify({ event: 'waiting-for-idle', endpointMayRemainOpen: true }));
      issue = '';
    }
  });
  const exited = new Promise((resolve) => {
    child.once('error', () => resolve(false));
    child.once('close', (code) => resolve(code === 0));
  });
  const start = new Promise((resolve) => {
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (line === 'Verified tray activation.') {
        trayActivated = true;
        console.error(JSON.stringify({ event: 'tray-activated' }));
      }
      if (line === 'Temporary window ready.') {
        ready = true;
        resolve(true);
      }
      if (line === 'Endpoint closed. Regular client restored.') restored = true;
    });
    exited.then(() => resolve(false));
  });
  let receipt, failure;
  try {
    if (!(await start)) {
      throw Error(
        'Native window unavailable. Check desktop activity, installation and permissions. ' +
          issue.trim().slice(-200),
      );
    }
    receipt = await dispatch();
  } catch (e) {
    failure = e;
  } finally {
    if (child.stdin.writable) child.stdin.end('finish\n');
    const clean = await exited;
    if (ready && (!clean || !restored))
      throw Error(
        'Regular desktop restoration unconfirmed. Verify the original turn and endpoint. Do not resubmit.',
      );
  }
  if (failure) throw failure;
  return { ...receipt, regularRestored: true, trayActivated, monitorSeconds: duration(seconds) };
}
module.exports = { automaticWindow, duration };
