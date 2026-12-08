'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'frontend', 'answer-player.js')).href);
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

class FakeAudio {
  static instances = [];
  constructor(src) {
    this.src = src;
    this.listeners = new Map();
    this.paused = false;
    this.removed = false;
    FakeAudio.instances.push(this);
  }
  addEventListener(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(handler);
  }
  emit(type) { for (const handler of this.listeners.get(type) ?? []) handler(); }
  pause() { this.paused = true; }
  removeAttribute() { this.removed = true; }
  play() { this.paused = false; return Promise.resolve(); }
}

test('the answer player resolves when playback finishes, not when it starts', async () => {
  const { createAnswerPlayer } = await load();
  FakeAudio.instances = [];
  const player = createAnswerPlayer(new AbortController().signal, { AudioClass: FakeAudio });
  let finished = false;
  const playing = player.play('AAAA', 'audio/mpeg').then(() => { finished = true; });
  await tick();
  assert.equal(finished, false, 'the promise must wait for the end of the sound');
  assert.equal(FakeAudio.instances[0].src, 'data:audio/mpeg;base64,AAAA');
  FakeAudio.instances[0].emit('ended');
  await playing;
  assert.equal(finished, true);
});

test('a new answer stops the previous one and resolves its promise', async () => {
  const { createAnswerPlayer } = await load();
  FakeAudio.instances = [];
  const player = createAnswerPlayer(new AbortController().signal, { AudioClass: FakeAudio });
  let firstFinished = false;
  const first = player.play('first', 'audio/mpeg').then(() => { firstFinished = true; });
  await tick();
  const second = player.play('second', 'audio/mpeg');
  await first;
  assert.equal(firstFinished, true);
  assert.equal(FakeAudio.instances[0].paused, true, 'the first answer is stopped');
  assert.equal(FakeAudio.instances[0].removed, true);
  let secondFinished = false;
  void second.then(() => { secondFinished = true; });
  await tick();
  assert.equal(secondFinished, false);
  FakeAudio.instances[1].emit('ended');
  await second;
  assert.equal(secondFinished, true);
});

test('an aborted screen stops and resolves the answer being played', async () => {
  const { createAnswerPlayer } = await load();
  FakeAudio.instances = [];
  const controller = new AbortController();
  const player = createAnswerPlayer(controller.signal, { AudioClass: FakeAudio });
  let finished = false;
  const playing = player.play('AAAA', 'audio/mpeg').then(() => { finished = true; });
  await tick();
  controller.abort();
  await playing;
  assert.equal(finished, true);
  assert.equal(FakeAudio.instances[0].paused, true);
});

test('a refused play resolves too, so the screen cannot stay busy', async () => {
  const { createAnswerPlayer } = await load();
  FakeAudio.instances = [];
  class RefusingAudio extends FakeAudio {
    play() { return Promise.reject(new Error('blocked')); }
  }
  const player = createAnswerPlayer(new AbortController().signal, { AudioClass: RefusingAudio });
  let finished = false;
  await player.play('AAAA', 'audio/mpeg').then(() => { finished = true; });
  assert.equal(finished, true);
});
