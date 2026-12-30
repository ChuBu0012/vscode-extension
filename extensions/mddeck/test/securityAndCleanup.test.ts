import { describe, expect, it } from 'bun:test';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import {
  cleanupTempPrintFiles,
  sweepStaleTempPrintFiles,
  writeTempPrintHtml,
} from '../src/export/htmlExporter';
import {
  isPathInsideRoot,
  isRealPathInsideAnyRoot,
  sanitizeHostHtml,
} from '../src/markdown/security';

describe('MDDeck Phase 1 Security & Cleanup', () => {
  it('hardens sanitizeHostHtml against self-closing iframes, forms, slash-event handlers, and entity-obfuscated URLs', () => {
    const hostile = [
      '<iframe src="https://evil.example.com/x"/>',
      '<iframe src="https://evil.example.com/unclosed">',
      '<form action="https://evil.example.com"><input type="submit" formaction="javascript:alert(1)"></form>',
      '<img/onerror="alert(1)" src="x">',
      '<a href="&#106;&#97;&#118;&#97;&#115;&#99;&#114;&#105;&#112;&#116;:alert(1)">click</a>',
      '<a href="java&#x09;script:alert(1)">tab</a>',
      '<iframe src="https://www.youtube.com/embed/abc" srcdoc="<script>alert(1)</script>"></iframe>',
    ].join('\n');

    const cleaned = sanitizeHostHtml(hostile, {
      isWorkspaceTrusted: true,
      trustedIframeHosts: ['www.youtube.com'],
    });

    expect(cleaned).not.toContain('evil.example.com/x"/>');
    expect(cleaned).not.toContain('<form');
    expect(cleaned).not.toContain('formaction');
    expect(cleaned).not.toContain('onerror');
    expect(cleaned).not.toContain('srcdoc');
    expect(cleaned).not.toContain('&#106;');
    expect(cleaned).not.toContain('java&#x09;script');
    expect(cleaned).toContain('Blocked embed from untrusted host');
    expect(cleaned).toContain('src="https://www.youtube.com/embed/abc"');
  });

  it('enforces lexical and symlink-resolved path containment', async () => {
    const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'mddeck-sec-path-'));
    const wsRoot = path.join(tmpBase, 'workspace');
    const outsideDir = path.join(tmpBase, 'outside');
    await fs.mkdir(wsRoot, { recursive: true });
    await fs.mkdir(outsideDir, { recursive: true });

    const insideFile = path.join(wsRoot, 'docs', 'guide.md');
    await fs.mkdir(path.dirname(insideFile), { recursive: true });
    await fs.writeFile(insideFile, '# Inside', 'utf8');

    const outsideFile = path.join(outsideDir, 'secret.css');
    await fs.writeFile(outsideFile, 'body {}', 'utf8');

    const symlinkEscape = path.join(wsRoot, 'escape.css');
    await fs.symlink(outsideFile, symlinkEscape);

    try {
      expect(isPathInsideRoot(insideFile, wsRoot)).toBe(true);
      expect(isPathInsideRoot(path.join(wsRoot, '../outside/secret.css'), wsRoot)).toBe(false);
      expect(isPathInsideRoot(`${wsRoot}-sibling/file.css`, wsRoot)).toBe(false);

      expect(await isRealPathInsideAnyRoot(insideFile, [wsRoot])).toBe(true);
      expect(await isRealPathInsideAnyRoot(outsideFile, [wsRoot])).toBe(false);
      // Symlink located inside wsRoot pointing outside must be rejected
      expect(await isRealPathInsideAnyRoot(symlinkEscape, [wsRoot])).toBe(false);
    } finally {
      await fs.rm(tmpBase, { recursive: true, force: true });
    }
  });

  it('sweeps stale temp print HTML files and cleans up session-tracked temp files', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mddeck-tmp-clean-'));
    try {
      const staleFile = path.join(tmpDir, 'mddeck-print-old-123.html');
      const unrelatedFile = path.join(tmpDir, 'other-file.html');
      await fs.writeFile(staleFile, '<html>stale</html>', 'utf8');
      await fs.writeFile(unrelatedFile, '<html>keep</html>', 'utf8');
      const past = new Date(Date.now() - 60 * 60 * 1000);
      await fs.utimes(staleFile, past, past);

      const created = await writeTempPrintHtml('spec.md', '<html>fresh</html>', tmpDir);

      // Stale file should have been swept, unrelated and freshly created must exist
      await expect(fs.access(staleFile)).rejects.toThrow();
      await expect(fs.access(unrelatedFile)).resolves.toBeNull();
      await expect(fs.access(created)).resolves.toBeNull();

      const removedExtra = await sweepStaleTempPrintFiles(tmpDir, 0);
      expect(removedExtra).toBe(1);

      const created2 = await writeTempPrintHtml('spec2.md', '<html>fresh2</html>', tmpDir);
      await cleanupTempPrintFiles();
      await expect(fs.access(created2)).rejects.toThrow();
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
