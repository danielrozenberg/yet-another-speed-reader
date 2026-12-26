/// <reference types="node" />

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';

import { By, Key, until } from 'selenium-webdriver';

import {
  clickToolbarButton,
  openOptionsPage,
  runInPage,
  startFirefox,
} from './firefox';

import type { Driver } from 'selenium-webdriver/firefox';

declare global {
  interface Window {
    /** Set by startReader(). */
    firstWord?: string;
  }
}

// 140 is the strict_min_version in the manifest.
const FIREFOX_VERSIONS = process.env.FIREFOX_VERSION
  ? [process.env.FIREFOX_VERSION]
  : ['140', 'esr', 'stable'];

const TIMEOUT_MS = 10_000;

for (const version of FIREFOX_VERSIONS) {
  describe(`Firefox ${version}`, () => {
    let driver: Driver;

    beforeEach(async () => {
      driver = await startFirefox(version);
    });

    afterEach(async () => {
      await driver.quit();
    });

    async function openArticle() {
      await driver.get(new URL('article.html', import.meta.url).href);
    }

    /** Selects text inside of the element. The selection is backwards when the anchor is after the focus. */
    async function select(selector: string, anchor: number, focus = anchor) {
      await runInPage(
        driver,
        (selector, anchor, focus) => {
          const textNode = document.querySelector(selector)?.firstChild ?? null;
          getSelection()?.setBaseAndExtent(
            textNode as Node,
            anchor,
            textNode as Node,
            focus,
          );
        },
        selector,
        anchor,
        focus,
      );
    }

    /** Starts the reader and returns the first word that it highlights. */
    async function startReader() {
      // Watch from inside of the page, since the reader can move on before WebDriver gets to look.
      await runInPage(driver, () => {
        const intervalId = setInterval(() => {
          const [range] = CSS.highlights.get('speed-reader-highlight') ?? [];
          const word = (range as Range | undefined)?.toString();
          if (word) {
            clearInterval(intervalId);
            window.firstWord = word;
          }
        }, 5);
      });
      await clickToolbarButton(driver);
      return driver.wait(
        () => runInPage(driver, () => window.firstWord),
        TIMEOUT_MS,
        'No word was highlighted',
      );
    }

    function getPanel() {
      return driver
        .findElement(By.css('#__speed-reader-control-panel > div'))
        .getShadowRoot();
    }

    test('starts at the selected word', async () => {
      await openArticle();
      await select('#first', 'One two th'.length);
      assert.equal(await startReader(), 'three');
    });

    test('starts at the first word of a backwards selection', async () => {
      await openArticle();
      await select('#first', 'One two three'.length, 'One '.length);
      assert.equal(await startReader(), 'two');
    });

    test('highlights the last word when starting after it', async () => {
      await openArticle();
      await select('#last', 'This is the end.'.length);
      assert.equal(await startReader(), 'end.');
    });

    test('adds up quick changes of the reading pace', async () => {
      await openArticle();
      await select('#first', 0);
      await startReader();

      // Dispatch all events at once, so that they arrive before the first change is saved.
      await runInPage(driver, () => {
        for (let i = 0; i < 5; i++) {
          window.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'ArrowUp' }),
          );
        }
      });

      const panel = await getPanel();
      await driver.wait(
        until.elementTextIs(
          await panel.findElement(By.css('.wordsPerMinute')),
          '350',
        ),
        TIMEOUT_MS,
      );
    });

    test('keeps focus on a slider and applies its value to the next page', async () => {
      const sliderId = 'hyphenated-word-length-threshold';
      const waitForThreshold = (value: string) =>
        driver.wait(async () => {
          // The page replaces the slider after it saves the value.
          const [saved, focusedId] = await runInPage(
            driver,
            (id) => [
              document.getElementById(id)?.getAttribute('value'),
              document.activeElement?.id,
            ],
            sliderId,
          );
          return saved === value && focusedId === sliderId;
        }, TIMEOUT_MS);

      await openOptionsPage(driver);
      await driver.wait(until.elementLocated(By.id(sliderId)), TIMEOUT_MS);
      await driver.findElement(By.id(sliderId)).sendKeys(Key.HOME);
      await waitForThreshold('3');
      // Goes to whichever element has focus, unlike WebElement.sendKeys().
      await driver.actions().sendKeys(Key.ARROW_RIGHT).perform();
      await waitForThreshold('4');

      await openArticle();
      await select('#hyphenated', 0);
      assert.equal(await startReader(), 'well-');
    });
  });
}
