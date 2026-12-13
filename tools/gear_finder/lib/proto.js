// The sim's protobuf types, loaded from the .proto files of the sim in use: the checkout's, or a downloaded one's.
'use strict';
const path = require('path');
const protobuf = require('protobufjs');

let protoDir = path.join(__dirname, '..', '..', '..', 'proto');
const GOOGLE_DIR = path.dirname(require.resolve('protobufjs/package.json'));

let root;
function loadRoot() {
	if (!root) {
		root = new protobuf.Root();
		root.resolvePath = (_, target) => path.join(target.startsWith('google/') ? GOOGLE_DIR : protoDir, target);
		root.loadSync('api.proto');
		root.resolveAll();
	}
	return root;
}

/** Reads the messages from another sim's .proto files from here on. */
function useProtoDir(dir) {
	protoDir = dir;
	root = undefined;
}

const type = name => loadRoot().lookupType(`proto.${name}`);

const encode = (name, object) => {
	const t = type(name);
	return Buffer.from(t.encode(t.fromObject(object)).finish());
};
const decode = (name, bytes) => type(name).decode(bytes);
// Enums as names and 64-bit integers as strings, the form protojson reads.
const toJson = (name, message) => type(name).toObject(message, { enums: String, longs: String, bytes: String, json: true });

module.exports = { loadRoot, useProtoDir, type, encode, decode, toJson };
