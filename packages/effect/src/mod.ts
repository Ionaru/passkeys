import { challengeTimeToLiveMilliseconds } from '@ionaru/passkeys';
import { Duration } from 'effect';

export const challengeTimeToLive: Duration.Duration = Duration.millis(
  challengeTimeToLiveMilliseconds,
);
