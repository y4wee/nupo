import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, mkdir, writeFile } from 'fs/promises';
import { join } from 'path';
import { tmpdir } from 'os';
import {
  scanManifestDependencies,
  scanManifestVersions,
  normalizeModuleVersion,
  computeModulesToUpdate,
} from '../services/manifest.js';

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'nupo-manifest-test-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function writeManifest(modulePath: string, content: string): Promise<void> {
  await mkdir(modulePath, { recursive: true });
  await writeFile(join(modulePath, '__manifest__.py'), content, 'utf-8');
}

describe('scanManifestDependencies', () => {
  it('returns no deps and manifestCount=0 when the directory does not exist', async () => {
    const result = await scanManifestDependencies(join(root, 'does-not-exist'));
    expect(result).toEqual({ deps: [], manifestCount: 0 });
  });

  it('returns no deps when a module has no external_dependencies', async () => {
    await writeManifest(join(root, 'mod_a'), `{\n    'name': 'Mod A',\n}\n`);
    const result = await scanManifestDependencies(root);
    expect(result).toEqual({ deps: [], manifestCount: 1 });
  });

  it('extracts python deps with double quotes', async () => {
    await writeManifest(join(root, 'mod_a'), `{
    "name": "Mod A",
    "external_dependencies": {
        "python": ["qrcode", "phonenumbers"],
    },
}
`);
    const result = await scanManifestDependencies(root);
    expect(result.deps).toEqual(['phonenumbers', 'qrcode']);
    expect(result.manifestCount).toBe(1);
  });

  it('extracts python deps with single quotes', async () => {
    await writeManifest(join(root, 'mod_a'), `{
    'name': 'Mod A',
    'external_dependencies': {
        'python': ['xlrd'],
    },
}
`);
    const result = await scanManifestDependencies(root);
    expect(result.deps).toEqual(['xlrd']);
  });

  it('de-duplicates and sorts deps across multiple modules', async () => {
    await writeManifest(join(root, 'mod_a'), `{'external_dependencies': {'python': ['zebra', 'qrcode']}}`);
    await writeManifest(join(root, 'mod_b'), `{'external_dependencies': {'python': ['qrcode', 'apple']}}`);
    const result = await scanManifestDependencies(root);
    expect(result.deps).toEqual(['apple', 'qrcode', 'zebra']);
    expect(result.manifestCount).toBe(2);
  });

  it('finds manifests nested in subdirectories', async () => {
    await writeManifest(join(root, 'nested', 'deep', 'mod_a'), `{'external_dependencies': {'python': ['foo']}}`);
    const result = await scanManifestDependencies(root);
    expect(result.deps).toEqual(['foo']);
    expect(result.manifestCount).toBe(1);
  });

  it('skips a module whose manifest has no python key in external_dependencies', async () => {
    await writeManifest(join(root, 'mod_a'), `{'external_dependencies': {'bin': ['wkhtmltopdf']}}`);
    const result = await scanManifestDependencies(root);
    expect(result.deps).toEqual([]);
    expect(result.manifestCount).toBe(1);
  });

  it('ignores files that are not named __manifest__.py', async () => {
    await mkdir(join(root, 'mod_a'), { recursive: true });
    await writeFile(join(root, 'mod_a', '__init__.py'), `import foo`, 'utf-8');
    const result = await scanManifestDependencies(root);
    expect(result.manifestCount).toBe(0);
  });
});

describe('scanManifestVersions', () => {
  it('returns an empty map when no path exists', async () => {
    expect(await scanManifestVersions([join(root, 'missing')])).toEqual({});
  });

  it('reads versions with single and double quotes, defaulting to 1.0', async () => {
    await writeManifest(join(root, 'repo', 'mod_a'), `{'name': 'A', 'version': '17.0.1.2.0'}`);
    await writeManifest(join(root, 'repo', 'mod_b'), `{"name": "B", "version": "1.1"}`);
    await writeManifest(join(root, 'repo', 'mod_c'), `{'name': 'C'}`);
    expect(await scanManifestVersions([join(root, 'repo')])).toEqual({
      mod_a: '17.0.1.2.0',
      mod_b: '1.1',
      mod_c: '1.0',
    });
  });

  it('finds modules nested in sub-folders', async () => {
    await writeManifest(join(root, 'repo', 'sub', 'mod_a'), `{'version': '2.0'}`);
    expect(await scanManifestVersions([join(root, 'repo')])).toEqual({ mod_a: '2.0' });
  });

  it('keeps the first occurrence across paths, in order', async () => {
    await writeManifest(join(root, 'first', 'mod_a'), `{'version': '1.0'}`);
    await writeManifest(join(root, 'second', 'mod_a'), `{'version': '9.0'}`);
    await writeManifest(join(root, 'second', 'mod_b'), `{'version': '3.0'}`);
    expect(await scanManifestVersions([join(root, 'first'), join(root, 'second')])).toEqual({
      mod_a: '1.0',
      mod_b: '3.0',
    });
  });
});

describe('normalizeModuleVersion', () => {
  it('prefixes the series on short versions', () => {
    expect(normalizeModuleVersion('1.0.3', '17.0')).toBe('17.0.1.0.3');
  });

  it('keeps versions already prefixed with the series', () => {
    expect(normalizeModuleVersion('17.0.1.0.3', '17.0')).toBe('17.0.1.0.3');
  });

  it('prefixes a version equal to the series', () => {
    expect(normalizeModuleVersion('17.0', '17.0')).toBe('17.0.17.0');
  });

  it('prefixes versions of another series', () => {
    expect(normalizeModuleVersion('16.0.1.0', '17.0')).toBe('17.0.16.0.1.0');
  });
});

describe('computeModulesToUpdate', () => {
  it('returns installed modules whose version is higher or lower, sorted', () => {
    const manifests = { mod_c: '1.1', mod_a: '17.0.1.0', mod_b: '2.0', mod_same: '1.0' };
    const installed = { mod_c: '17.0.1.0', mod_a: '17.0.2.0', mod_b: '17.0.2.0', mod_same: '17.0.1.0' };
    expect(computeModulesToUpdate(manifests, installed, '17.0')).toEqual(['mod_a', 'mod_c']);
  });

  it('ignores modules not installed or without a manifest', () => {
    const manifests = { not_installed: '2.0' };
    const installed = { sale: '17.0.1.2' };
    expect(computeModulesToUpdate(manifests, installed, '17.0')).toEqual([]);
  });

  it('flags an installed module with an empty database version', () => {
    expect(computeModulesToUpdate({ mod_a: '1.0' }, { mod_a: '' }, '17.0')).toEqual(['mod_a']);
  });
});
