import { randomUUID } from 'node:crypto';
import { examples, findDefault, parseTyped, releaseIntent, resolveIntent, UserError } from './routing.mjs';

export class Companion {
  connected = false;
  revision = 0;
  notice = '';

  constructor({ host, voice, defaultName = 'TPM', desktop = false, shortcut } = {}) {
    this.host = host;
    this.voice = voice;
    this.defaultName = defaultName;
    this.desktop = desktop;
    this.shortcut = shortcut;
    this.sessions = host ? [] : examples;
    this.current = this.tpm = host ? null : 'lead';
  }

  get busy() { return this.activity?.status === 'waiting'; }

  get canWait() {
    return Boolean(this.host?.canWait?.(this.sessions.find(s => s.id === this.current)));
  }

  view() {
    const { revision, current, tpm, connected, notice, draft, pending, voice } = this;
    return {
      revision, current, tpm, connected, notice,
      activity: this.activity && { ...this.activity },
      disconnected: connected && this.host.disconnected, canWait: this.canWait,
      canConnect: Boolean(this.host), sourceLabel: this.host?.label, loadLabel: this.host?.loadLabel,
      canRecord: Boolean(voice), windowShortcut: this.shortcut?.enabled,
      canPublish: Boolean(voice?.canPublish), published: Boolean(voice?.published),
      sessions: this.sessions.map(({ id, title, detail }) => ({ id, title, detail })),
      choices: pending?.choices.map(s => s.id),
      pendingText: pending?.intent.text,
      preview: draft && {
        id: draft.id, recipient: draft.session.id, text: draft.text, once: draft.once,
        onRelease: draft.onRelease, offline: draft.review?.offline,
        chat: draft.review?.label, queued: draft.review?.queued, waiting: draft.review?.waiting, error: draft.error,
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

  async review(session, options) {
    if (!session) throw new UserError('Choose a live recipient before enabling voice.');
    this.activity.step = 'review';
    const reference = await this.host.review(session, options);
    if (reference.updatedTitle) session.title = reference.updatedTitle;
    return reference;
  }

  checkChoiceExpiry() {
    if (this.pending?.expires && Date.now() >= this.pending.expires) {
      this.pending = undefined;
      throw new UserError('That choice expired. Nothing sent. Repeat the whole message.');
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
        if (!this.connected || (this.host.disconnected && !draft.review?.offline)) {
          throw new UserError('Host disconnected. Check the chat before trying again.');
        }
        const delivery = await this.host.send(draft.session, draft.review, draft.text);
        if (delivery === 'queued') this.notice = `Host confirmed a queued follow-up for ${draft.session.title}.`;
        else if (delivery === 'started') this.notice = `Host accepted the turn for ${draft.session.title}.`;
        else if (delivery === 'waiting') this.notice = `Waiting locally for ${draft.session.title}. Cancel in Outbox.`;
        else if (delivery === 'review') this.notice = 'Saved locally. Check the recipient in Outbox. No automatic delivery.';
        else if (delivery === 'sending') this.notice = 'Checking host confirmation. See Outbox for the result.';
        else if (delivery === 'cancelled') this.notice = 'Cancelled in Outbox.';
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
      this.voiceReady = false;
      this.sessions = [];
      this.current = this.tpm = null;
      const list = await this.host.list();
      // Only the initial load can select a default. Refresh opens new connections.
      if (!this.connected) {
        if (this.host.resolvePin) {
          const pinned = this.host.resolvePin(list, this.defaultName);
          await this.review(pinned, { automatic: true });
          this.tpm = pinned.id;
        } else {
          this.tpm = findDefault(list, this.defaultName);
        }
        this.current = this.tpm;
      }
      this.connected = true;
      this.sessions = list;
      if (this.current && this.host.canWait && !this.host.resolvePin) {
        const selected = list.find(s => s.id === this.current);
        this.tpm = this.current = null;
        await this.review(selected);
        if (findDefault(list, this.defaultName) === selected.id) this.tpm = this.current = selected.id;
      }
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
      if (!this.connected) throw new UserError(`${this.host.loadLabel} first.`);
      if (this.host.disconnected && !this.canWait) throw new UserError('Host disconnected. Refresh the session list.');
      if (!this.sessions.length) throw new UserError('The host lists no available sessions. Refresh the session list.');
    }
    if (action === 'prepare' && this.desktop && this.host && this.voice && !this.pending) {
      this.voiceReady = false;
      await this.review(this.sessions.find(s => s.id === this.current), { automatic: true });
      this.shortcut?.save(input.windowShortcut === true);
      this.voiceReady = true;
      return;
    }
    if ((action === 'tpm' || action === 'switch') && !this.pending) {
      const session = this.sessions.find(s => s.id === input.id);
      if (!session) throw new UserError('That session is unavailable. Refresh the list.');
      if (this.host?.canWait) await this.review(session);
      if (action === 'tpm') this.tpm = session.id;
      this.current = session.id;
      this.notice = `Now talking to ${session.title}.`;
      return;
    }

    const release = action === 'release' && this.desktop && this.voiceReady;
    const automatic = release && (!this.pending || Boolean(this.pending.expires));
    let intent;
    if (action === 'type' && typeof input.text === 'string') {
      intent = parseTyped(input.text, this.sessions, this.pending);
    } else if (release || (action === 'voice' && this.voice && !this.desktop)) {
      this.activity.step = 'voice';
      this.checkChoiceExpiry();
      try {
        if (release) {
          const clip = { audio: input.audio };
          if (this.shortcut?.enabled && input.windowHold === true) {
            clip.windowHold = true;
            clip.image = input.image;
          }
          const result = await this.voice.interpret(clip, [], Boolean(this.pending), true);
          if (result === undefined) return; // A short clip leaves any pending choice intact.
          intent = releaseIntent(result);
        } else {
          const menu = this.pending?.choices ?? this.sessions;
          intent = await this.voice.interpret(input, menu.map(s => s.title), Boolean(this.pending));
        }
      } catch (error) {
        if (automatic) this.pending = undefined;
        throw error;
      }
    } else {
      throw new UserError('That action is unavailable in this mode.');
    }
    // Typed names, numbered buttons and slow voice replies must use the same deadline.
    if (intent?.kind !== 'cancel') this.checkChoiceExpiry();
    const result = resolveIntent(intent, this);
    this.pending = result.pending;
    if (automatic && this.pending) this.pending.expires = Date.now() + 120_000;
    this.notice = result.notice ?? '';
    if (release && intent.kind === 'cancel') this.notice = 'Cancelled. Nothing sent to a chat.';
    const named = automatic && ['tell', 'switch'].includes(intent.kind) && intent.target.trim().toLowerCase() !== 'tpm';
    if (result.draft) {
      this.draft = result.draft;
      if (this.connected) {
        const { session } = this.draft;
        const { title } = session;
        this.draft.review = await this.review(session, { automatic, named });
        if (automatic) this.draft.onRelease = true;
        if (this.draft.review.updatedTitle) {
          this.notice = `The host updated the name of "${title}". Check the new name before confirming.`;
        }
      }
      this.draft.id = randomUUID();
      this.draft.expires = Date.now() + 120_000;
    }
    if (result.current) {
      if (automatic || this.host?.canWait) {
        const session = this.sessions.find(s => s.id === result.current);
        await this.review(session, { automatic, named });
        this.notice = `Now talking to ${session.title}.`;
      }
      this.current = result.current;
    }
  }
}
