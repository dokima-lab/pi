// Preloaded into the Dokima process under test (NODE_OPTIONS=--import=...). Appends one line per
// outgoing connection and DNS lookup to $DOKIMA_NET_LOG, so tests can prove nothing reaches the internet.
// It only observes; connections still happen as normal.

import dns from "node:dns";
import fs from "node:fs";
import net from "node:net";

const logFile = process.env.DOKIMA_NET_LOG;

function log(line) {
	if (!logFile) return;
	try {
		fs.appendFileSync(logFile, `${line}\n`);
	} catch {
		// The log is best effort; never break the process under test.
	}
}

const originalConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
	const first = Array.isArray(args[0]) ? args[0][0] : args[0];
	if (first && typeof first === "object") {
		log(first.path ? "connect pipe:" : `connect ${first.host ?? "localhost"}:${first.port}`);
	} else if (typeof first === "string" && Number.isNaN(Number(first))) {
		log("connect pipe:");
	} else {
		log(`connect ${typeof args[1] === "string" ? args[1] : "localhost"}:${first}`);
	}
	return originalConnect.apply(this, args);
};

const originalLookup = dns.lookup;
dns.lookup = function (hostname, ...rest) {
	log(`dns ${hostname}`);
	return originalLookup.call(this, hostname, ...rest);
};
