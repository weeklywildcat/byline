# Story lifecycle

A Story has one visible lifecycle. In the guided workflow, reporters press actions and never choose a stage ([story flow](#flow) can change that). The code is `packages/newsroom-screens/src/story/lifecycle.ts` (the projection), `apps/newsroom/src/newsroom/lifecycle.ts` (the semantic endpoint) and `packages/newsroom-screens/src/story/attention.ts` (Story Attention).

## Stages

**Pitch → Reporting → Drafting → Review → Ready**, plus two exceptions, **On Hold** and **Dropped**. **Published** is never a stage anyone chooses: it is derived from the Story's publication state.

Review and Ready are not reached by choosing them. Submitting for review moves a Story into Review; the last approval moves it to Ready ([review](review.md)). Typing and autosave never move a Story.

### Projection, not migration

Storage keeps the older workflow values (`story-plans.workflow`, saved views and history all use them), so the lifecycle is a *projection* over them. Nothing was rewritten.

| Stored value | Shown as |
| --- | --- |
| `pitch` | Pitch |
| `assigned`, `reporting` | Reporting |
| `writing` | Drafting |
| `editing` | Review |
| `ready` | Ready |
| `on-hold`, `dropped` | On Hold, Dropped |

New writes use one stored value per stage; `assigned` is never written again (assignment is an attribute, not a stage). Every reader and every incoming stage id goes through `lifecyclePhase` / `storedStage`, so an old link, saved view or API caller that still says `writing` keeps working.

## Moves

`POST /api/byline/stories/:id/lifecycle` with `{ transition, expectedRevision? }`:

| Transition | Who | From → to |
| --- | --- | --- |
| Accept pitch | Editors and the Story's editor | Pitch → Reporting |
| Start drafting | Anyone who manages the Story (its writers) | Reporting → Drafting |
| Put on hold, Drop | Editors and the Story's editor | any open stage → On Hold / Dropped |
| Resume | Editors and the Story's editor | back to the stage it was sidelined from |

Each move locks the Story's plan row and compares the revision the client saw, so a double click or a stale tab never moves a Story twice. Staff cannot force Review or Ready from the Board, the Story header or the API.

**Dropped is not Trash.** Dropped is an editorial decision that keeps the Story in the newsroom's lists as dropped. Move to trash is Payload's recoverable delete and is available in every stage from the Story's publication actions. They are separate and never conflated.

## Story flow {#flow}

Editors choose how Stories move, under **Review workflows → How stories move** (the `story-flow` Global, `GET`/`PATCH /api/byline/story-flow`). The rules above are the **Guided workflow**, which is the default.

**Writers move their own stories** (`open`) changes this:

- Anyone who manages a Story sets its stage from the badge in the Story header, or with Move to on the Board and List. Accepting a pitch is not required, and they can put it on hold, drop and resume it.
- Choosing Review (**Mark as needs review**) submits the Story, for editors too. One editor reviews it: the Story's editor, or any editor when none is set. Review workflows are not used.
- Ready is still set only by approval or by an editor.
- Moving between Pitch, Reporting and Drafting keeps requested changes open. Taking a Story out of Review, or moving it to Ready, On Hold or Dropped, closes the review, and nobody is told an editor sent it back.
- Asking for review again on an approved Story starts a new review.

Switching the setting moves no Story. A review already open finishes the steps it started with.

## Creating a Story {#create}

New story is a title and **Create pitch**. Behind **Add details**: Section, writers, deadline and template. Writers and deadline are editor-only; staff creating a Story are its writer. The dialog stays small on purpose: everything else can wait for the Story screen.

## Editor override {#override}

Story details has a **Stage** control for editors. Choosing a stage there is the one way a person sets Review or Ready by hand. It cancels any open review run, so a Story is never in Ready with a review still waiting on someone.

## Story Attention {#attention}

One Story is one unit of attention. Its sources, appointments, media work, checklist and review feed a single deterministic, server-side result that the Board, Peek and the Story screen all read. Nothing in the UI recalculates it, and it is explainable: fixed rules in a fixed priority order, no scoring.

In priority order: routing failed, changes requested, review assigned, deadline overdue, appointment soon, media due, checklist due, waiting on a source, media needed, deadline soon, ready to publish.

A Board card shows its one main signal, and a second only when both are urgent. Peek lists the same signals as **Next**. A signal says where acting on it happens in the Story. Home consumption of Story Attention is intentionally not part of this documentation yet.
