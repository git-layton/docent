# Docent Direction — One Assistant, Continuity as the Moat

_Decision note. Supersedes the multi-persona + tool-rack framing. Relates to
`concept-canvas-design.md` (comprehension), `alexis-sidecar-spec.md` (persona being retired),
`agent-model-rationale.md` / `model-recommendations-plan.md` (model lineup),
`knowledge-graph-curation-design.md` (the KB)._

## The problem

Docent feels like it "isn't working." The cause is a **metaphor collision** — it speaks two
contradictory languages at once:

- **tool/agent**: "Recents" (recent *files*), multiple named personas (Alexis, Codey),
  discrete "chats" you must organize and re-orient inside, a 14-model picker;
- **person/relationship**: persistent memory, continuity, "talk to it like a person."

The friction between them — not any single broken feature — is what reads as "not working."
And a correction to our own framing: **Docent is about comprehension/guidance, not warmth.**
Warmth can be a tone layer; it is not the point.

## What we're betting on (research-backed)

- **The "person" response is real and automatic.** CASA / *The Media Equation* (Reeves & Nass
  1996; MASA, Lombard & Xu 2021): people apply social rules to software with minimal cues,
  unconsciously. So the person-feel is a genuine human response — and warmth needn't be forced.
- **Continuity/memory is the differentiator, not autonomy.** The agent craze is widely called
  overhyped (~90% on benchmarks vs ~24% of real tasks; "workflows with sunglasses"), and
  memory is the most-cited differentiator — "memory design matters more than model selection."
  2025–26 long-term-memory research (EchoMem; Reflective Memory Management, ACL 2025;
  EngramaBench, which uses *graph retrieval*) validates Docent's knowledge-graph approach.
- **Conversations → knowledge base fixes PKM's #1 failure.** "Second brain" tools (Roam,
  Obsidian, Tana) fail on *keeping the system current* (manual upkeep). Auto-populating the
  graph from conversations removes that burden — and Docent already has the extraction
  machinery, just not wired to chats.
- **Honest caveats.** The memory *moat* is a bet, not proven (memory layers are themselves an
  unproven category). Companion AI (Replika/Character.ai) shows real parasocial-dependence and
  consent/deletion risks — so design for consent and deletion from the start.

## Decisions

1. **One assistant — Docent.** Finish retiring Alexis and the lingering Codey naming (Codey's
   engineering judgment survives as a surface skill, not a persona).
2. **One continuous thread + optional named threads** — the iMessage model, not Slack's
   channel sprawl. Threads are an escape valve for genuinely separate tracks, still the *same*
   assistant. Retire "Recents" (browsing chats as documents).
3. **Conversations are the knowledge base.** The graph/memory is the durable layer ("what
   Docent knows"); transcripts are just the live view. "New since you left" replaces retrieval.
4. **One mind + hidden reflexes.**
   - **Default brain = a local model, auto-ensured on first run** — zero config, no key, always
     works. This is the "it just works for anyone" guarantee.
   - **Cloud is the optional upgrade** (add a key to get smarter): **Claude** (sharpest
     comprehension/judgment), **Gemini 2.5 Pro** (huge context + cheap vision), **Kimi K3**
     (1M context, open-ish — the independence play).
   - **Reflexes** (small, local, invisible): *eyes* (vision), *recall* (embeddings — not built
     yet; the #1 build), *housekeeping* (routing / thread-detection / consolidation).
   - **Warmth = system-prompt tone, never a model choice.**
5. **Simplify the store.** The general default already never picks a coder-role model; keep
   coder models in the catalog (the Code nudge and the recommendation tests depend on them) but
   **hide the sprawl behind "see all."** The user sees one recommended local pick + "connect a
   cloud brain." This is a UI change, **not** a data deletion — never remove a model a user has
   already selected (never-wipe rule).
6. **Simplify nav / kill Agent Settings.** The sidebar is a rack of *tools* — the tool/agent
   language again. For one assistant: foreground **Chat + Knowledge Base**; keep **To-Do**;
   demote **Activity** (a debug view); **remove Documents / Create App as destinations** (Docent
   produces a doc/app into the canvas *from a conversation*; the tab types stay); rename
   **"Agent Settings" → plain "Settings"** (model/account, memory & consent — never orphan model
   selection); **remove Alexis** (Docent is the whole thing now).

## Packaging reality (why decision 4 matters)

The app bundles the *engine* (`llama-server` + libs), **not a model** — models download on
demand. So today a fresh install is *not* pre-configured; a cloud brain fundamentally needs the
user's own key. Auto-updates preserve existing config (though a release forces re-granting Mac
permissions). "Local default, auto-ensured" (decision 4) is what turns a fresh install into
something that just works with no key and no choice.

## Roadmap (NOT this round)

- **First-run auto-ensure of the local default** — the just-works guarantee (onboarding
  behavior; `OnboardingWizard`, `recommendSetup` already picks the per-Mac model).
- One primary thread + named threads; retire the Recents surface.
- **Conversation → graph ingestion**: extend `extractAndWriteGraph`
  (`src/services/graphEntityExtractor.ts`) with a `'conversation'` source kind, called on
  settled turns — the concrete realization of "conversations = KB."
- **Embedding reflex** (semantic recall): search is lexical-only today
  (`src/services/universalSearch.ts`); this is the memory backbone and the #1 priority build.
- **Consent/deletion controls** for accumulated memory.

## This round (shipping now)

This note · model wizard reordered comprehension-first with optional-upgrade framing ·
persona / nav / Agent-Settings cleanup · model-store "see all" simplification.

---

### Sources
- Computers Are Social Actors / Media Equation — https://en.wikipedia.org/wiki/Computers_are_social_actors · https://en.wikipedia.org/wiki/The_Media_Equation
- Long-term conversational memory (2025–26) — EchoMem (arXiv 2612.05380) · Reflective Memory Management, ACL 2025 (arXiv 2503.08026) · EngramaBench, graph retrieval (arXiv 2604.21229)
- Agent hype vs. substance — https://www.taskade.com/blog/are-ai-agents-overhyped.md · https://towardsdatascience.com/what-makes-a-true-ai-agent-rethinking-the-pursuit-of-autonomy-547ab54f4995
- PKM / personal knowledge graphs — https://infranodus.com/docs/personal-knowledge-management · https://tana.inc/blog/what-is-personal-knowledge-management
