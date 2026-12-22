import { challengeTimeToLiveMilliseconds } from '@ionaru/passkeys/server';
import { Duration } from 'effect';

export const challengeTimeToLive: Duration.Duration = Duration.millis(
  challengeTimeToLiveMilliseconds,
);
