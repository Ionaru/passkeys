import {
  type ChallengeEntry,
  createMemoryChallengeStore,
  type MemoryChallengeStoreOptions,
} from '@ionaru/passkeys/server';
import { Context, Effect, Layer, Option } from 'effect';

/** The storage for pending challenges. */
export interface PasskeyChallengesShape {
  /**
   * Keeps the entry, at least until `entry.expiresAt`. A ceremony that is never finished leaves its entry behind, so
   * delete entries after that moment, with a time to live or a periodic clean-up.
   */
  readonly put: (challengeId: string, entry: ChallengeEntry) => Effect.Effect<void>;
  /**
   * Removes the entry and returns it, or none when there is none. Must be one atomic step, so that a challenge works only
   * once. Returning an expired entry is harmless: the ceremonies refuse it. The ID is always a UUID.
   */
  readonly take: (challengeId: string) => Effect.Effect<Option.Option<ChallengeEntry>>;
}

const PasskeyChallengesBase: Context.ServiceClass<
  PasskeyChallenges,
  '@ionaru/effect-passkeys/PasskeyChallenges',
  PasskeyChallengesShape
> = Context.Service<PasskeyChallenges, PasskeyChallengesShape>()(
  '@ionaru/effect-passkeys/PasskeyChallenges',
);

/**
 * Where pending challenges are kept. Each one is short-lived and works once.
 *
 * A challenge does not know which group of endpoints issued it. When one server has two groups with different rules for
 * signing up, give each its own `PasskeyChallenges`. Otherwise a sign-up that starts in one can finish in the other.
 */
export class PasskeyChallenges extends PasskeyChallengesBase {
  /**
   * Keeps pending challenges in memory. Only for a server that runs as one process: another process, or the next one after
   * a restart, does not know them. Every build of the layer has its own.
   *
   * A full purpose drops its oldest challenge, so a flood of started ceremonies can cancel those of real users. Limit the
   * request rate of the endpoints that start one.
   */
  static readonly memory = (
    options: MemoryChallengeStoreOptions = {},
  ): Layer.Layer<PasskeyChallenges> =>
    Layer.sync(PasskeyChallenges)(() => {
      const store = createMemoryChallengeStore(options);
      return {
        put: (challengeId, entry) => Effect.sync(() => store.saveChallenge(challengeId, entry)),
        take: (challengeId) =>
          Effect.sync(() => Option.fromNullOr(store.takeChallenge(challengeId))),
      };
    });
}
