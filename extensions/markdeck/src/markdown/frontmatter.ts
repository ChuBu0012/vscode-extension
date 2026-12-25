import yaml from 'js-yaml';
import type { FrontmatterData, FrontmatterField } from '../types';

export interface ExtractedFrontmatter {
  frontmatter: FrontmatterData | null;
  body: string;
  /** Number of source lines consumed by the frontmatter block (for accurate data-line offsets). */
  lineOffset: number;
}

function formatScalar(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  if (value instanceof Date) {
    return value.toISOString().slice(0, 10);
  }
  if (typeof value === 'object') {
    return JSON.stringify(value);
  }
  return String(value);
}

function recordToFields(obj: Record<string, unknown>): FrontmatterField[] {
  const fields: FrontmatterField[] = [];
  for (const [key, value] of Object.entries(obj)) {
    if (value === undefined || value === null) {
      continue;
    }
    if (Array.isArray(value)) {
      const items = value.map((item) => formatScalar(item)).filter(Boolean);
      fields.push({
        key,
        value: items.join(', '),
        isList: true,
        items,
      });
    } else {
      fields.push({
        key,
        value: formatScalar(value),
      });
    }
  }
  return fields;
}

/**
 * Lightweight TOML frontmatter parser for common key = value / key = ["a", "b"] pairs.
 */
function parseSimpleToml(raw: string): FrontmatterField[] {
  const fields: FrontmatterField[] = [];
  const lines = raw.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || (line.startsWith('[') && line.endsWith(']'))) {
      continue;
    }
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const key = line.slice(0, eqIndex).trim().replace(/^["']|["']$/g, '');
    const valStr = line.slice(eqIndex + 1).trim();

    if (valStr.startsWith('[') && valStr.endsWith(']')) {
      const inner = valStr.slice(1, -1).trim();
      const items = inner
        ? inner
            .split(',')
            .map((part) => part.trim().replace(/^["']|["']$/g, ''))
            .filter(Boolean)
        : [];
      fields.push({
        key,
        value: items.join(', '),
        isList: true,
        items,
      });
    } else {
      const cleaned = valStr.replace(/^["']|["']$/g, '');
      fields.push({ key, value: cleaned });
    }
  }

  return fields;
}

export function extractFrontmatter(markdown: string): ExtractedFrontmatter {
  const normalized = markdown.replace(/^\uFEFF/, '');

  // YAML frontmatter: --- ... ---
  const yamlMatch = normalized.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (yamlMatch) {
    const raw = yamlMatch[1];
    const consumed = yamlMatch[0];
    const lineOffset = consumed.split(/\r?\n/).length - 1;
    try {
      const parsed = yaml.load(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const fields = recordToFields(parsed as Record<string, unknown>);
        if (fields.length > 0) {
          return {
            frontmatter: { format: 'yaml', fields, raw },
            body: normalized.slice(consumed.length),
            lineOffset,
          };
        }
      }
    } catch {
      // Invalid YAML: fall through and render as normal markdown.
    }
  }

  // TOML frontmatter: +++ ... +++
  const tomlMatch = normalized.match(/^\+\+\+[ \t]*\r?\n([\s\S]*?)\r?\n\+\+\+[ \t]*(?:\r?\n|$)/);
  if (tomlMatch) {
    const raw = tomlMatch[1];
    const consumed = tomlMatch[0];
    const lineOffset = consumed.split(/\r?\n/).length - 1;
    const fields = parseSimpleToml(raw);
    if (fields.length > 0) {
      return {
        frontmatter: { format: 'toml', fields, raw },
        body: normalized.slice(consumed.length),
        lineOffset,
      };
    }
  }

  return {
    frontmatter: null,
    body: normalized,
    lineOffset: 0,
  };
}
