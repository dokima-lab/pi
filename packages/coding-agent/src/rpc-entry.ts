#!/usr/bin/env node
import { APP_NAME } from "./config.ts";
import { configureHttpDispatcher } from "./core/http-dispatcher.ts";
import { startDokima } from "./dokima/launcher.ts"; // DOKIMA: the RPC entry goes through Dokima's launcher too

process.title = `${APP_NAME}-rpc`;
process.env.PI_CODING_AGENT = "true";
process.env.AI_AGENT = "pi";
process.emitWarning = (() => {}) as typeof process.emitWarning;

configureHttpDispatcher();

startDokima(["--mode", "rpc", ...process.argv.slice(2)]);
