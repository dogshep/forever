// The sim's protobuf types, loaded from the checkout's own .proto files.
'use strict';
const path = require('path');
const protobuf = require('protobufjs');

const PROTO_DIR = path.join(__dirname, '..', '..', '..', 'proto');
const GOOGLE_DIR = path.dirname(require.resolve('protobufjs/package.json'));

let root;
function loadRoot() {
	if (!root) {
		root = new protobuf.Root();
		root.resolvePath = (_, target) => path.join(target.startsWith('google/') ? GOOGLE_DIR : PROTO_DIR, target);
		root.loadSync('api.proto');
		root.resolveAll();
	}
	return root;
}

const type = name => loadRoot().lookupType(`proto.${name}`);

const encode = (name, object) => {
	const t = type(name);
	return Buffer.from(t.encode(t.fromObject(object)).finish());
};
const decode = (name, bytes) => type(name).decode(bytes);
// Enums as names and 64-bit integers as strings, the form protojson reads.
const toJson = (name, message) => type(name).toObject(message, { enums: String, longs: String, bytes: String, json: true });

module.exports = { loadRoot, type, encode, decode, toJson };
