#!/usr/bin/env node
import { setupCli } from "./cli/setup.ts";
import { startDokima } from "./dokima/launcher.ts"; // DOKIMA: Dokima's launcher instead of pi's main()

setupCli();
startDokima(process.argv.slice(2));
