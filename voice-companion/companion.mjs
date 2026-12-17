import { randomUUID } from 'node:crypto';
import { examples, findDefault, parseTyped, resolveIntent, UserError } from './routing.mjs';

export class Companion {
  connected = false;
  revision = 0;
  notice = '';

  constructor({ host, voice, defaultName = 'TPM' } = {}) {
    this.host = host;
    this.voice = voice;
    this.defaultName = defaultName;
    this.sessions = host ? [] : examples;
    this.current = this.tpm = host ? null : 'lead';
  }

  get busy() { return this.activity?.status === 'waiting'; }

  view() {
    const { revision, current, tpm, connected, notice, draft, pending, voice } = this;
    return {
      revision, current, tpm, connected, notice,
      activity: this.activity && { ...this.activity },
      disconnected: connected && this.host.disconnected,
      canConnect: Boolean(this.host), localEditors: Boolean(this.host?.localEditors), canRecord: Boolean(voice),
      canPublish: Boolean(voice?.canPublish), published: Boolean(voice?.published),
      sessions: this.sessions.map(({ id, title, detail }) => ({ id, title, detail })),
      choices: pending?.choices.map(s => s.id),
      pendingText: pending?.intent.text,
      preview: draft && {
        id: draft.id, recipient: draft.session.id, text: draft.text, once: draft.once,
        chat: draft.chat?.label, queued: draft.chat?.queued, waiting: draft.chat?.waiting, error: draft.error,
      },
    };
  }

  async act(action, input = {}) {
    if (action === 'state') return this.view();
    if (this.busy || input.revision !== this.revision) {
      throw new UserError('The companion changed. Refresh before continuing.');
    }
    this.activity = { step: 'command', status: 'waiting' };
    this.revision++;
    this.notice = '';
    try {
      await this.update(action, input);
      this.activity.status = 'done';
      return this.view();
    } catch (error) {
      this.activity.status = 'failed';
      if (this.draft && !this.draft.id && !this.draft.error) {
        this.draft.error = error instanceof UserError ? error.message : 'Check the chat before trying again.';
      }
      throw error;
    }
  }

  async update(action, input) {
    if (action === 'cancel') {
      this.notice = this.draft && !this.draft.id ? 'Preview dismissed.' : 'Cancelled. Nothing sent.';
      this.draft = this.pending = undefined;
      return;
    }
    if (action === 'confirm') {
      this.activity.step = 'confirm';
      const draft = this.draft;
      if (!draft?.id || input.id !== draft.id) {
        throw new UserError('Preview expired. Prepare a new one.');
      }
      // Consume the approval before I/O, keeping a read-only copy if the acknowledgement is lost.
      draft.id = undefined;
      if (Date.now() >= draft.expires) throw new UserError('Preview expired. Prepare a new one.');
      if (this.host) {
        if (!this.connected || this.host.disconnected) throw new UserError('Host disconnected. Check the chat before trying again.');
        const delivery = await this.host.send(draft.session, draft.chat, draft.text);
        if (delivery === 'queued') this.notice = `Host confirmed a queued follow-up for ${draft.session.title}.`;
        else if (delivery === 'started') this.notice = `Host accepted the turn for ${draft.session.title}.`;
        else throw new UserError('Delivery unconfirmed. Check the chat before trying again.');
      } else {
        this.notice = `Simulated delivery to ${draft.session.title}. Nothing sent.`;
      }
      this.draft = undefined;
      return;
    }
    if (this.draft) throw new UserError('Confirm or discard the current preview first.');
    if (action === 'connect' && this.host && !this.pending) {
      this.activity.step = 'connect';
      const list = await this.host.list();
      const has = id => list.some(s => s.id === id);
      this.tpm = this.connected ? (has(this.tpm) ? this.tpm : null) : findDefault(list, this.defaultName);
      this.current = !this.connected ? this.tpm : (has(this.current) ? this.current : null);
      this.connected = true;
      this.sessions = list;
      this.notice = !list.length ? 'The host lists no available sessions.'
        : this.current ? 'Session list updated.' : 'Choose your TPM or switch to a session.';
      return;
    }
    if (action === 'publish' && this.voice?.canPublish && !this.pending) {
      this.activity.step = 'publish';
      await this.voice.publish();
      this.notice = 'Separate session published locally. Use Stop companion to withdraw it.';
      return;
    }
    if (this.host) {
      if (!this.connected) throw new UserError(this.host.localEditors ? 'Load VS Code sessions first.' : 'Load AHP sessions first.');
      if (this.host.disconnected) throw new UserError('Host disconnected. Refresh the session list.');
      if (!this.sessions.length) throw new UserError('The host lists no available sessions. Refresh the session list.');
    }
    if ((action === 'tpm' || action === 'switch') && !this.pending) {
      const session = this.sessions.find(s => s.id === input.id);
      if (!session) throw new UserError('That session is unavailable. Refresh the list.');
      if (action === 'tpm') this.tpm = session.id;
      this.current = session.id;
      this.notice = `Now talking to ${session.title}.`;
      return;
    }

    let intent;
    if (action === 'type' && typeof input.text === 'string') {
      intent = parseTyped(input.text, this.sessions, this.pending);
    } else if (action === 'voice' && this.voice) {
      this.activity.step = 'voice';
      const menu = this.pending?.choices ?? this.sessions;
      intent = await this.voice.interpret(input, menu.map(s => s.title), Boolean(this.pending));
    } else {
      throw new UserError('That action is unavailable in this mode.');
    }
    const result = resolveIntent(intent, this);
    this.pending = result.pending;
    this.notice = result.notice ?? '';
    if (result.draft) {
      this.draft = result.draft;
      if (this.connected) {
        this.activity.step = 'review';
        const { session } = this.draft;
        this.draft.chat = await this.host.review(session);
        // The SDK can resolve a provisional catalog title on first subscription.
        const { sessionTitle } = this.draft.chat;
        if (sessionTitle && sessionTitle !== session.title) {
          this.notice = `The host updated the name of "${session.title}". Check the new name before confirming.`;
          session.title = sessionTitle;
        }
      }
      this.draft.id = randomUUID();
      this.draft.expires = Date.now() + 120_000;
    }
    if (result.current) this.current = result.current;
  }
}
