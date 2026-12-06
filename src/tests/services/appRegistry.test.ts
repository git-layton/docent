import { describe, it, expect } from 'vitest';
import { APPS, ALL_APPS, PARKED_APP_IDS, appDocId, appSearchDocs, appCatalogPrompt } from '../../data/appRegistry';

describe('APPS catalog', () => {
  it('has unique, stable ids', () => {
    const ids = ALL_APPS.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('no longer includes the retired agentforge-code app', () => {
    expect(ALL_APPS.some((a) => a.id === 'agentforge-code')).toBe(false);
  });

  it('parks Apple-app clones out of the active launcher while keeping focused core surfaces', () => {
    for (const id of ['inbox', 'messages', 'calendar', 'notes']) {
      expect(PARKED_APP_IDS.has(id)).toBe(true);
      expect(APPS.some((a) => a.id === id)).toBe(false);
    }
    for (const id of ['knowledge-graph', 'doc', 'canvas', 'todo', 'chat', 'browser', 'settings']) {
      expect(APPS.some((a) => a.id === id)).toBe(true);
    }
  });

  it('every app has an open() handler', () => {
    for (const a of ALL_APPS) expect(typeof a.open).toBe('function');
  });
});

describe('appDocId', () => {
  it('namespaces app ids so results trace back to an AppEntry', () => {
    expect(appDocId('knowledge-graph')).toBe('app-knowledge-graph');
    // Round-trips: a search doc id resolves to exactly one app.
    for (const a of APPS) {
      expect(APPS.filter((x) => appDocId(x.id) === appDocId(a.id))).toHaveLength(1);
    }
  });
});

describe('appSearchDocs', () => {
  const docs = appSearchDocs();

  it('emits one App SearchDoc per active app, id via appDocId', () => {
    expect(docs).toHaveLength(APPS.length);
    for (const d of docs) {
      expect(d.kind).toBe('App');
      expect(d.id).toBe(appDocId(d.id.replace(/^app-/, '')));
    }
  });

  it('carries keywords in body (matched) not in the title (displayed)', () => {
    const kb = docs.find((d) => d.id === 'app-knowledge-graph')!;
    expect(kb.title).toBe('Knowledge Graph');
    expect(kb.body).toContain('memory');
  });
});

describe('appCatalogPrompt', () => {
  it('lists active apps with a use-when line and omits parked Apple-app clones', () => {
    const prompt = appCatalogPrompt();
    expect(prompt).toContain('Knowledge Graph:');
    expect(prompt).toContain('Document:');
    expect(prompt).not.toContain('Inbox:');
    expect(prompt).not.toContain('Calendar:');
  });
});
