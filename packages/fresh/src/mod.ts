import { challengeTimeToLiveMilliseconds } from '@ionaru/passkeys/server';
import type { Middleware } from 'fresh';

export const challengeTimeToLiveSeconds: number = challengeTimeToLiveMilliseconds / 1000;

export type PasskeysMiddleware<State> = Middleware<State>;
