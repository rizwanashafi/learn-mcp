// postgres/cf/polyfills.js uses EventEmitter from 'node:events'. When
// sql.end() closes a connection, connection.js calls socket.removeAllListeners()
// BEFORE the read loop's pending tcp.reader.read() throws "This socket has been
// closed." — leaving no 'error' listener. EventEmitter then throws synchronously,
// creating an unhandled rejection that Vitest counts as a test failure even though
// all 76 tests pass. Patch EventEmitter.prototype.emit to silently swallow that
// specific 'error' event when no listener is registered (the EventEmitter default
// is to throw, which is what causes the unhandled rejection).
import { EventEmitter } from "node:events";

const _emit = EventEmitter.prototype.emit;
EventEmitter.prototype.emit = function (
  this: EventEmitter,
  event: string,
  ...args: unknown[]
): boolean {
  if (
    event === "error" &&
    this.listenerCount("error") === 0 &&
    args[0] instanceof TypeError &&
    (args[0] as TypeError).message === "This socket has been closed."
  ) {
    return false;
  }
  return _emit.call(this, event, ...args);
} as typeof EventEmitter.prototype.emit;
