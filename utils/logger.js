const config = require('../src/config');

const LEVELS = {
  error: 0,
  warn: 1,
  info: 2,
  debug: 3
};

const currentLevel =
  LEVELS[config.logLevel] !== undefined ? LEVELS[config.logLevel] : LEVELS.info;

function emit(level, message, extra) {
  if (LEVELS[level] > currentLevel) return;

  const prefix = `[${new Date().toISOString()}] ${level.toUpperCase()}`;

  if (extra !== undefined) {
    console[level](prefix, message, extra);
  } else {
    console[level](prefix, message);
  }
}

module.exports = {
  error: (message, extra) => emit('error', message, extra),
  warn: (message, extra) => emit('warn', message, extra),
  info: (message, extra) => emit('info', message, extra),
  debug: (message, extra) => emit('debug', message, extra)
};
