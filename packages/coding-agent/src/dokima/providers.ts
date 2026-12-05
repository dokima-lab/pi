/**
 * Dokima: which of pi's built-in model providers Dokima offers. Radius is pi's own hosted service;
 * using it would send requests to pi's servers, so Dokima leaves it out of the model list and /login.
 * A provider the user adds in models.json is not affected.
 */

import { RADIUS_PROVIDER_ID } from "../core/radius.ts";

export function dokimaOffersProvider(provider: { id: string }): boolean {
	return provider.id !== RADIUS_PROVIDER_ID;
}
