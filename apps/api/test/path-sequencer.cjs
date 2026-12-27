'use strict';
// Deterministic test order: by file path, always. Jest's default sequencer orders by "failed last time, then slowest first, then largest file", which depends on a cache
// that does not exist on a fresh CI runner and differs between a developer's machine and CI: the same commit ran its heaviest files at different points of the run, so a
// failure that depends on position (heap size, how long the database has been churning) could not be reproduced from the log. Path order is the same everywhere.
// `shard()` is inherited: jest assigns files to shards by a hash of the path relative to rootDir (not by size or history), so `--shard=2/4` is the same set of files on every
// machine, and sort() then orders each shard by path.
const Sequencer = require('@jest/test-sequencer').default;

class PathSequencer extends Sequencer {
  sort(tests) {
    return [...tests].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }
}

module.exports = PathSequencer;
