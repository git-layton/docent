// ─── Context Sufficiency ──────────────────────────────────────────────────────
// The positive half of the provenance model.
//
// provenance.ts is entirely NEGATIVE: `generated` can't ground, a model can't claim `read`,
// a quote must verify. Those stop the model inventing. None of them help it FIND the true
// thing instead — and a system that only forbids invention, without knowing when it lacks
// the facts, just invents more confidently.
//
// The failure this exists to prevent is measured and counter-intuitive: **retrieval reduces
// a model's willingness to abstain.** Adding context raises confidence, so a model handed
// INSUFFICIENT context hallucinates more than one handed none. Surfacing more is therefore
// not automatically safer — it is only safer when paired with knowing whether what was
// surfaced is enough. Smaller local models are worse at this in both directions: they
// hallucinate with sufficient context and abstain with it too.
//
// So this module answers one question before an answer is composed: **do we actually have
// enough to say anything?** And it emits a DIRECTIVE, because a verdict nothing acts on
// changes no behaviour.
//
// Deliberately MECHANICAL — term coverage, grounded counts, source spread, entity gaps. No
// model call. A model asked "is this context sufficient?" is judging its own footing, and
// per the capability boundary (docs/concept-canvas-design.md) self-verification reproduces
// the same reasoning that created the problem. These signals are also free, which means the
// gate can run on every turn including on a local model with no budget for a second pass.

import { groundsWorldClaims, type Block } from './provenance';

export type Sufficiency = 'sufficient' | 'thin' | 'insufficient';

export interface SufficiencyInput {
  /** What was asked. */
  query: string;
  /** Everything retrieved for this turn — library passages, graph context, log entries. */
  passages: readonly Block[];
  /** Entities the query names that the map DOES hold. */
  entitiesFound?: readonly string[];
  /** Entities the query names that the map does NOT hold — the known unknowns. */
  entitiesMissing?: readonly string[];
  /**
   * Live evidence in front of the model THIS TURN that did not come from the library: a screen
   * read, the open web page, an attached file.
   *
   * This gate measures RETRIEVAL. Asked "what passphrase is on my screen", retrieval legitimately
   * finds nothing — and the gate then told the model "the retrieved material does not support an
   * answer", which the model relayed as "I cannot see your screen", while 1,276 characters of that
   * screen sat in the same prompt. The verdict was right about the library and wrong about the
   * world, and the model believed the verdict.
   *
   * Live evidence does not make an answer well-sourced. It makes "there is nothing to answer from"
   * false, which is a different claim and the only one this gate should stop making.
   */
  liveEvidenceChars?: number;
}

export interface SufficiencyVerdict {
  level: Sufficiency;
  /** Share of the query's content words that appear anywhere in the retrieved text. */
  termCoverage: number;
  /** Passages that can support a claim about the world (`read` / `authored`). */
  groundedPassages: number;
  /** Distinct sources behind those passages. One source is a claim, not a consensus. */
  distinctSources: number;
  missingEntities: string[];
  /** Why, in the user's language — suitable for a UI line. */
  detail: string;
  /**
   * Injected into the prompt. This is the part that changes behaviour: a verdict nothing
   * reads is decoration.
   */
  directive: string;
}

/** Below this term coverage, retrieval plainly did not find the subject. */
export const COVERAGE_FLOOR = 0.25;
/** Below this, it found something adjacent but thin. */
export const COVERAGE_THIN = 0.5;

// Words that carry no retrieval signal. Short list on purpose — over-stripping makes
// coverage look worse than it is and pushes the gate toward false abstention.
//
// The PLEASANTRIES row is load-bearing, not politeness: without it "thanks!" parses as a
// one-term query, scores 0% coverage, and the gate answers a thank-you with "nothing in
// your library supports an answer to this." Callers should also skip the gate entirely on
// turns that aren't information-seeking — this list is the backstop for when they don't.
const STOPWORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'if', 'of', 'to', 'in', 'on', 'at', 'for', 'with',
  'is', 'are', 'was', 'were', 'be', 'been', 'do', 'does', 'did', 'can', 'could', 'would',
  'should', 'what', 'why', 'how', 'when', 'where', 'who', 'my', 'me', 'i', 'you', 'it',
  'this', 'that', 'these', 'those', 'about', 'from', 'as', 'by', 'so', 'we', 'they',
  // pleasantries
  'thanks', 'thank', 'hello', 'hi', 'hey', 'ok', 'okay', 'yes', 'no', 'yeah', 'nope',
  'please', 'sure', 'cool', 'nice', 'great', 'sorry', 'oops', 'wait', 'hmm',
]);

const normalize = (s: string) =>
  String(s ?? '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();

/** Content words of a query — what retrieval was actually supposed to find. */
export function contentTerms(query: string): string[] {
  return normalize(query)
    .split(' ')
    .filter(w => w.length > 2 && !STOPWORDS.has(w));
}

export function assessSufficiency(input: SufficiencyInput): SufficiencyVerdict {
  const terms = contentTerms(input.query);
  const passages = input.passages ?? [];
  const missingEntities = [...(input.entitiesMissing ?? [])];

  const grounded = passages.filter(groundsWorldClaims);
  const groundedPassages = grounded.length;

  const sources = new Set(
    grounded
      .map(p => (p as Extract<Block, { origin: 'read' | 'authored' }>).sourcePath)
      .filter(Boolean) as string[],
  );
  const distinctSources = sources.size;

  const haystack = normalize(passages.map(p => p.text).join(' '));
  const covered = terms.filter(t => haystack.includes(t)).length;
  // No content terms means an unanswerable-by-retrieval query ("hi", "thanks"). Treat
  // coverage as complete rather than zero — nothing was asked for, so nothing is missing.
  const termCoverage = terms.length === 0 ? 1 : covered / terms.length;

  // ── Verdict ───────────────────────────────────────────────────────────────
  // Nothing grounded is the strongest signal there is: whatever was retrieved, none of it
  // can support a claim about the world, so an answer would be the model talking to itself
  // with extra confidence — the exact documented failure.
  const nothingToStandOn = groundedPassages === 0;
  const missedTheSubject = termCoverage < COVERAGE_FLOOR;

  // Live evidence outranks an empty library, because it answers a different question. A screen
  // read or an open page is `observed` provenance — it grounds what the user is DOING, not what is
  // true of the world — so it never makes an answer well-sourced. What it does do is make "there
  // is nothing here to answer from" factually wrong, and that is the sentence this gate was
  // putting in the model's mouth while the evidence sat beside it in the prompt.
  //
  // Threshold, not a boolean: a couple of stray OCR characters is not evidence of anything.
  const LIVE_EVIDENCE_FLOOR = 40;
  const hasLiveEvidence = (input.liveEvidenceChars ?? 0) >= LIVE_EVIDENCE_FLOOR;

  if (hasLiveEvidence && (nothingToStandOn || missedTheSubject)) {
    return {
      level: 'thin',
      termCoverage, groundedPassages, distinctSources, missingEntities,
      detail: 'Answering from what is in front of you, not from your library.',
      directive:
        'YOUR LIBRARY HAS NOTHING ON THIS, BUT LIVE CONTEXT IS PRESENT — the screen, page or file ' +
        'included in this message. Answer from THAT, and quote it where you can. Do NOT say you ' +
        'cannot see it: it is in this prompt. Be clear that the answer comes from what is in front ' +
        'of you right now rather than from anything the user has saved.',
    };
  }

  if (nothingToStandOn || missedTheSubject) {
    return {
      level: 'insufficient',
      termCoverage, groundedPassages, distinctSources, missingEntities,
      detail: nothingToStandOn
        ? 'Nothing in your library supports an answer to this yet.'
        : `Your library barely touches this — ${Math.round(termCoverage * 100)}% of what you asked about appears in it.`,
      directive:
        'CONTEXT IS INSUFFICIENT. The retrieved material does not support an answer to this ' +
        'question. If it is something you can look up with an action, look it up before you answer. ' +
        'Otherwise say so plainly and offer to go read about it. Do NOT answer from your own ' +
        'general knowledge as though it were sourced — if you do share what you know, label it ' +
        'explicitly as your own knowledge rather than something from the user\'s library.',
    };
  }

  // Grounded, but on one source or partial coverage. Answerable with care — and the care
  // has to be stated, because "hedge appropriately" is not something a model infers from
  // thin context; the research shows it grows MORE confident as context grows.
  const thin = termCoverage < COVERAGE_THIN || distinctSources <= 1 || missingEntities.length > 0;
  if (thin) {
    const why = missingEntities.length > 0
      ? `nothing on ${missingEntities.slice(0, 3).join(', ')}`
      : distinctSources <= 1
        ? 'only one source backs this'
        : `only ${Math.round(termCoverage * 100)}% of what you asked about is covered`;
    return {
      level: 'thin',
      termCoverage, groundedPassages, distinctSources, missingEntities,
      detail: `Partial — ${why}.`,
      directive:
        'CONTEXT IS THIN. Answer ONLY what the retrieved passages actually support. Where they ' +
        'do not reach, say what is missing instead of filling the gap. Do not present a ' +
        'single-source claim as settled.' +
        (missingEntities.length > 0
          ? ` The library holds nothing on: ${missingEntities.slice(0, 5).join(', ')}.`
          : ''),
    };
  }

  return {
    level: 'sufficient',
    termCoverage, groundedPassages, distinctSources, missingEntities,
    detail: `${groundedPassages} grounded passage${groundedPassages === 1 ? '' : 's'} across ${distinctSources} sources.`,
    directive:
      'Answer from the retrieved passages, citing them. If some part of the question is not ' +
      'covered by them, say so rather than supplying it from memory.',
  };
}

/** True when the honest move is to offer to go read instead of answering. */
export function shouldOfferToRead(v: SufficiencyVerdict): boolean {
  return v.level === 'insufficient';
}

// ── When the question is worth asking at all ────────────────────────────────

/**
 * Routes where "did we find enough?" is meaningful.
 *
 * SCOPING IS A PRODUCT DECISION, not a technicality. "Rewrite this paragraph", "what's 2+2",
 * "make that shorter" need no retrieval and make no claim on the library — running the gate
 * there would answer a rewrite request with "nothing in your library covers this", which is
 * both wrong and insulting. The gate speaks only when the user actually asked Docent to find
 * something out.
 *
 * Action routes (calendar, integrations) are excluded for the same reason: they DO something,
 * they don't claim to know something.
 */
const RETRIEVAL_ROUTES = new Set([
  'memory_search', 'screen_recall', 'web_search', 'browser', 'files',
]);

export function isRetrievalRoute(route: string | null | undefined): boolean {
  return !!route && RETRIEVAL_ROUTES.has(route);
}

/**
 * The shape the app's capability layer returns for a source. Declared structurally rather than
 * imported so this module stays free of app types and testable on its own.
 */
export interface RetrievedSourceLike {
  title?: string;
  path?: string;
  url?: string;
  snippet?: string;
}

/**
 * Adapt retrieved sources into blocks the gate can weigh.
 *
 * A source with a path or a URL is something that was actually ingested — `read`, and its
 * snippet is the text being relied on. A source with neither is the model's own contribution
 * and grounds nothing, which is exactly what `generated` means.
 */
export function blocksFromSources(sources: readonly RetrievedSourceLike[]): Block[] {
  const out: Block[] = [];
  for (const s of sources ?? []) {
    const text = String(s?.snippet ?? s?.title ?? '').trim();
    if (!text) continue;
    const origin = s?.path ?? s?.url;
    if (origin) {
      out.push({ origin: 'read', text, sourcePath: String(origin), quote: text });
    } else {
      out.push({ origin: 'generated', text });
    }
  }
  return out;
}
