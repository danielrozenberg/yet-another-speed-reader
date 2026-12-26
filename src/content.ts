import { voidifyAsync } from './common/async';
import { SettingsController } from './common/settings';
import { ControlPanel, createOrGetControlPanel } from './content/controlpanel';
import { createOrGetHighlight } from './content/highlight';
import { isTextNodeVisible } from './content/visibility';
import { splitWords } from './content/words';

import type { Browser } from 'webextension-polyfill';
import type { Settings } from './common/settings';
import type { PlaybackState } from './content/playbackstate';
import type { Delay } from './content/words';

declare const browser: Browser;
declare const window: Window & {
  speedReaderInstance?: SpeedReader;
};

interface State {
  playbackState: PlaybackState;
  tickTimeoutId?: number;
  currentWordIndex: number;
}

interface Word {
  startTextNode: Node;
  rangeStartOffset: number;
  endTextNode: Node;
  rangeEndOffset: number;
  delay: Delay;
}

const WPM_DELTA = 10;

const DEFAULT_STATE: State = {
  playbackState: 'paused',
  currentWordIndex: NaN,
};

function noOpLogger() {
  /* no-op */
}

class SpeedReader {
  logger: typeof console.log = console.log;

  abortController: AbortController | null = null;
  words: Word[] = [];
  highlight: Highlight = createOrGetHighlight();
  range: Range = new Range();

  settings: Settings = SettingsController.DEFAULT_SETTINGS;
  state: State = DEFAULT_STATE;
  wordsPerMinuteUpdate: Promise<void> = Promise.resolve();

  controlPanel: ControlPanel = createOrGetControlPanel();

  constructor() {
    browser.storage.sync.onChanged.addListener(
      voidifyAsync(async (changes) => {
        if ('settings' in changes && changes.settings.newValue) {
          this.logger('Settings changed:', changes);
          // Fetch settings from storage to get all values, since the settings do not store default values in storage.
          const settings = await SettingsController.get();
          this.updateSettings(settings);
        }
      }),
    );
  }

  startSpeedReading(settings: Settings) {
    const selection = window.getSelection();
    // Use the range start, not the anchor, which is the end of a backwards selection.
    const selectionRange = selection?.rangeCount
      ? selection.getRangeAt(0)
      : undefined;
    if (selectionRange?.startContainer.nodeType !== Node.TEXT_NODE) {
      this.controlPanel.showErrorMessage();
      return;
    }

    this.abortController = new AbortController();
    const { signal } = this.abortController;

    // Must come first, since splitting the words depends on the settings.
    this.updateSettings(settings);

    const currentWordIndex = this.prepareWordsList(selectionRange);
    this.highlight.add(this.range);

    this.state = { playbackState: 'running', currentWordIndex };

    window.addEventListener(
      'keydown',
      voidifyAsync(this.handleKeydown.bind(this)),
      { signal },
    );
    window.addEventListener('keyup', this.handleKeyup.bind(this), { signal });
    this.addControlPanelEventListeners(signal);

    this.controlPanel.showActionBar();
    this.tick();
  }

  close() {
    this.logger('Speed reading cancelled');
    this.controlPanel.close();

    this.highlight.clear();
    clearTimeout(this.state.tickTimeoutId);
    this.abortController?.abort();
    this.abortController = null;
  }

  updateSettings(settings: Settings) {
    this.logger = settings.verbose ? console.log : noOpLogger;
    this.logger('Updating settings:', settings);

    this.settings = settings;
    document.body.style.setProperty(
      '--speed-reader--highlight-color-background',
      settings.highlightBackgroundColor,
    );
    document.body.style.setProperty(
      '--speed-reader--highlight-color-text',
      settings.highlightTextColor,
    );
    this.controlPanel.setWordsPerMinute(settings.wordsPerMinute);
  }

  /**
   * Prepares a list of words to be highlighted for speed reading and determines the index of the word where the user's
   * selection starts.
   *
   * Each word in the returned list is represented by its containing text node and the start and end offsets within that
   * node.
   */
  private prepareWordsList({ startContainer, startOffset }: Range) {
    this.words.length = 0;

    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
    );

    let currentWordIndex = 0;
    while (walker.nextNode()) {
      if (walker.currentNode === startContainer) {
        currentWordIndex = this.words.length;
      }

      const { textContent } = walker.currentNode;
      if (!textContent) {
        continue;
      }

      if (!isTextNodeVisible(walker.currentNode)) {
        continue;
      }

      for (const { start, end, delay, punctuationOnly } of splitWords(
        textContent,
        this.settings.hyphenatedWordLengthThreshold,
      )) {
        // Merge punctuation with the previous word and assign it the same delay type, since such characters are
        // typically read together with the preceding word.
        if (punctuationOnly && this.words.length > 0) {
          const previousWord = {
            ...this.words[this.words.length - 1],
            endTextNode: walker.currentNode,
            rangeEndOffset: end,
            delay,
          };
          this.words[this.words.length - 1] = previousWord;
          continue;
        }

        this.words.push({
          startTextNode: walker.currentNode,
          rangeStartOffset: start,
          endTextNode: walker.currentNode,
          rangeEndOffset: end,
          delay,
        });
      }

      // Skip the words of the selected node that end before the selection starts.
      if (walker.currentNode === startContainer) {
        while (
          this.words[currentWordIndex]?.endTextNode === startContainer &&
          this.words[currentWordIndex].rangeEndOffset <= startOffset
        ) {
          currentWordIndex++;
        }
      }
    }

    // Every word is skipped when the selection starts after the last one.
    return Math.min(currentWordIndex, this.words.length - 1);
  }

  private addControlPanelEventListeners(signal: AbortSignal) {
    this.controlPanel.addEventListener(
      'open-settings',
      async () => {
        this.logger('Opening settings');
        this.pause();
        await browser.runtime.sendMessage({
          action: 'open-settings',
        } as MessageOpenSettings);
      },
      { signal },
    );
    this.controlPanel.addEventListener(
      'toggle-pause',
      () => {
        if (this.state.playbackState !== 'running') {
          this.resume();
        } else {
          this.pause();
        }
      },
      { signal },
    );
    this.controlPanel.addEventListener(
      'increase-wpm',
      async () => {
        await this.changeWordsPerMinute(WPM_DELTA);
      },
      { signal },
    );
    this.controlPanel.addEventListener(
      'decrease-wpm',
      async () => {
        await this.changeWordsPerMinute(-WPM_DELTA);
      },
      { signal },
    );
    this.controlPanel.addEventListener(
      'close',
      () => {
        this.close();
      },
      { signal },
    );
    this.controlPanel.addEventListener(
      'start-hold',
      () => {
        this.hold();
      },
      { signal },
    );
    this.controlPanel.addEventListener(
      'release-hold',
      () => {
        if (this.state.playbackState === 'held') {
          this.resume();
        }
      },
      { signal },
    );
    this.controlPanel.addEventListener(
      'previous-word',
      () => {
        this.hold();
        this.state.currentWordIndex--;
        this.tick();
      },
      { signal },
    );
    this.controlPanel.addEventListener(
      'next-word',
      () => {
        this.hold();
        this.state.currentWordIndex++;
        this.tick();
      },
      { signal },
    );
  }

  private handleKeyup(event: KeyboardEvent) {
    if (event.key === 'Control' && this.state.playbackState === 'held') {
      this.resume();
    }
  }

  private async handleKeydown(event: KeyboardEvent) {
    switch (event.key) {
      case ' ':
        event.preventDefault();
        if (this.state.playbackState !== 'running') {
          this.resume();
        } else {
          this.pause();
        }
        break;

      case 'Control':
        this.hold();
        break;

      case 'ArrowRight':
        event.preventDefault();
        this.state.currentWordIndex++;
        this.pause();
        this.tick();
        break;

      case 'ArrowLeft':
        event.preventDefault();
        this.state.currentWordIndex--;
        this.pause();
        this.tick();
        break;

      case 'ArrowUp':
        event.preventDefault();
        await this.changeWordsPerMinute(WPM_DELTA);
        break;

      case 'ArrowDown':
        event.preventDefault();
        await this.changeWordsPerMinute(-WPM_DELTA);
        break;
    }
  }

  // Save one change at a time and apply it right away, so quick repeated changes build on each other instead of on a
  // stale value.
  private async changeWordsPerMinute(delta: number) {
    this.wordsPerMinuteUpdate = this.saveWordsPerMinute(
      delta,
      this.wordsPerMinuteUpdate,
    );
    await this.wordsPerMinuteUpdate;
  }

  private async saveWordsPerMinute(
    delta: number,
    previousUpdate: Promise<void>,
  ) {
    await previousUpdate;
    try {
      this.updateSettings(
        await SettingsController.update({
          wordsPerMinute: this.settings.wordsPerMinute + delta,
        }),
      );
    } catch (error) {
      console.error('Failed to save words per minute:', error);
    }
  }

  private pause() {
    if (this.state.playbackState === 'paused') {
      return;
    }
    this.logger('Speed reading paused');
    this.controlPanel.setPlaybackState('paused');
    this.state.playbackState = 'paused';
    clearTimeout(this.state.tickTimeoutId);
    this.state.tickTimeoutId = undefined;
  }

  private hold() {
    if (this.state.playbackState !== 'running') {
      return;
    }
    this.logger('Speed reading held');
    this.controlPanel.setPlaybackState('held');
    this.state.playbackState = 'held';
    clearTimeout(this.state.tickTimeoutId);
    this.state.tickTimeoutId = undefined;
  }

  private resume() {
    if (this.state.playbackState === 'running') {
      return;
    }
    this.logger('Speed reading resumed');
    this.controlPanel.setPlaybackState('running');
    this.state.playbackState = 'running';
    this.tick();
  }

  private tick() {
    this.state.currentWordIndex = Math.max(0, this.state.currentWordIndex);
    if (this.state.currentWordIndex >= this.words.length) {
      this.logger('Speed reading completed');
      this.state.currentWordIndex = this.words.length - 1;
      this.pause();
      return;
    }

    const {
      startTextNode,
      rangeStartOffset,
      endTextNode,
      rangeEndOffset,
      delay,
    } = this.words[this.state.currentWordIndex];
    this.range.setStart(startTextNode, rangeStartOffset);
    this.range.setEnd(endTextNode, rangeEndOffset);
    this.scrollToRange();

    if (this.state.playbackState !== 'running') {
      return;
    }

    this.state.tickTimeoutId = window.setTimeout(
      () => {
        this.state.currentWordIndex++;
        this.tick();
      },
      (60_000 / this.settings.wordsPerMinute) * this.delayMultiplier(delay),
    );
  }

  private scrollToRange() {
    const { top: rangeTop, height: rangeHeight } =
      this.range.getBoundingClientRect();
    const top =
      rangeTop + rangeHeight / 2 + window.scrollY - window.innerHeight / 2;
    window.scrollTo({ top, behavior: 'instant' });

    const { top: lineHighlightTop, bottom: lineHighlightBottom } =
      this.range.getBoundingClientRect();
    this.controlPanel.setTopAndBottom(lineHighlightTop, lineHighlightBottom);
  }

  private delayMultiplier(delay: Word['delay']) {
    switch (delay) {
      case 'short':
        return this.settings.shortDelayMultiplier;
      case 'long':
        return this.settings.longDelayMultiplier;
      case 'regular':
      default:
        return 1.0;
    }
  }
}

void (async () => {
  window.speedReaderInstance?.close();

  const settings = await SettingsController.get();

  window.speedReaderInstance ??= new SpeedReader();
  window.speedReaderInstance.startSpeedReading(settings);
})();
