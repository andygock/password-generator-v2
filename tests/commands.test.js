// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CHARSETS } from '../src/charsets';
import { getCommands } from '../src/commands';
import { benchmarks } from '../src/benchmarks';

function checkPassword(password, charset, bits) {
  const expected =
    charset.key === 'base64'
      ? Math.ceil(bits / 6)
      : Math.ceil(bits / Math.log2(charset.charset.length));
  expect(password.length).toBe(expected);
  expect(
    Array.from(password).every((character) =>
      charset.charset.includes(character)
    )
  ).toBe(true);
}

const bash =
  process.platform === 'win32'
    ? join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git/bin/bash.exe')
    : 'bash';
const runBash = (script) =>
  spawnSync(bash, ['--noprofile', '--norc', '-c', script], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 5000,
  });
const hasBashTools =
  runBash('command -v openssl && command -v head && command -v tr').status ===
  0;

function checkClipboardCommand(executable, args, charset, bits, options = {}) {
  const result = spawnSync(executable, args, {
    encoding: 'utf8',
    windowsHide: true,
    ...options,
  });
  expect(result.status).toBe(0);
  expect(result.stdout.length).toBe(0);
  checkPassword(result.stderr.trim(), charset, bits);
}

describe('executable command templates', () => {
  for (const charset of CHARSETS) {
    it(`generates valid ${charset.key} in Node and browser JavaScript`, () => {
      for (const bits of [8, 128, 512]) {
        const commands = getCommands(charset.key, bits);
        const node = commands.find((row) => row.language === 'Node.js').command;
        const nodeResult = vm.runInNewContext(node + '\npassphrase;', {
          require: createRequire(import.meta.url),
        });
        checkPassword(nodeResult, charset, bits);
        const browser = commands.find(
          (row) => row.language === 'Browser JS'
        ).command;
        checkPassword(
          vm.runInNewContext(browser, {
            window: { crypto: webcrypto },
            btoa,
          }),
          charset,
          bits
        );
      }
    });

    it.skipIf(!hasBashTools)(
      `runs ${charset.key} in Bash with strict error handling`,
      () => {
        for (const bits of [8, 128, 512]) {
          const { command } = getCommands(charset.key, bits).find(
            (row) => row.language === 'Bash'
          );
          const result = runBash('set -eo pipefail; ' + command);
          expect(result.status).toBe(0);
          checkPassword(result.stdout.trim(), charset, bits);
        }
      }
    );

    it.skipIf(process.platform !== 'win32')(
      `copies ${charset.key} without echoing it in Windows PowerShell and CMD`,
      () => {
        // Shadow clipboard writes in the child process; tests never replace the
        // user's clipboard or print generated secrets in the test output.
        // Capture writes on stderr to verify them independently of stdout.
        const clipboardStub =
          "$ProgressPreference='SilentlyContinue';function Set-Clipboard { [CmdletBinding()] param([string]$Value) [Console]::Error.WriteLine($Value) };";
        for (const bits of [8, 128, 512]) {
          const commands = getCommands(charset.key, bits);
          const script = commands.find(
            (row) => row.language === 'PowerShell*'
          ).command;
          checkClipboardCommand(
            'powershell.exe',
            [
              '-NoProfile',
              '-NonInteractive',
              '-EncodedCommand',
              Buffer.from(
                "$ErrorActionPreference='Stop';" + clipboardStub + script,
                'utf16le'
              ).toString('base64'),
            ],
            charset,
            bits
          );
        }
        const cmd = getCommands(charset.key, 128).find(
          (row) => row.language === 'Windows CMD*'
        ).command;
        const safeCmd = cmd.replace(
          'powershell -Command "',
          'powershell -NoProfile -NonInteractive -Command "' + clipboardStub
        );
        checkClipboardCommand(
          'cmd.exe',
          ['/d', '/v:on', '/s', '/c', '"' + safeCmd + '"'],
          charset,
          128,
          { windowsVerbatimArguments: true }
        );
      },
      20000
    );
  }

  it.skipIf(!hasBashTools)(
    'propagates failures without printing a secret',
    () => {
      for (const [charset, failingTool] of [
        ['base64', 'openssl'],
        ['base62', 'head'],
      ]) {
        const { command } = getCommands(charset, 128).find(
          (row) => row.language === 'Bash'
        );
        const result = runBash(
          `${failingTool}() { printf 'partial'; return 42; }; ${command}`
        );
        expect(result.status).toBe(42);
        expect(result.stdout.length).toBe(0);
      }
    }
  );
});

it('keeps benchmark identities, settings and rates explicit', () => {
  expect(new Set(benchmarks.map((row) => row.hashMode)).size).toBe(
    benchmarks.length
  );
  expect(benchmarks.every((row) => row.settings && row.rate > 0)).toBe(true);
  expect(benchmarks.find((row) => row.hashMode === 7500).name).toContain(
    'AS-REQ'
  );
  expect(
    benchmarks
      .find((row) => row.hashMode === 11600)
      .links.map((link) => link.label)
  ).toEqual(['7-Zip']);
  expect(benchmarks.find((row) => row.hashMode === 3200).settings).toContain(
    'Cost 5'
  );
});
