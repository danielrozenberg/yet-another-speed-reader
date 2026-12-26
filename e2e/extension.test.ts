/// <reference types="node" />

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';

import { By, Key, until } from 'selenium-webdriver';

import {
  clickToolbarButton,
  openOptionsPage,
  runInPage,
  setViewport,
  startFirefox,
  touch,
} from './firefox';

import type { Driver } from 'selenium-webdriver/firefox';
import type { TouchAction } from './firefox';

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

    async function waitForPanelToBeRemoved() {
      await driver.wait(async () => {
        const panels = await driver.findElements(
          By.css('#__speed-reader-control-panel'),
        );
        return panels.length === 0;
      }, TIMEOUT_MS);
    }

    test('removes the control panel when closing with its button', async () => {
      await openArticle();
      await select('#first', 0);
      await startReader();

      const panel = await getPanel();
      const closeButton = await panel.findElement(
        By.css('.always-show button'),
      );
      await closeButton.click();
      await waitForPanelToBeRemoved();
    });

    test('starts again after closing and replacing the body', async () => {
      await openArticle();
      await select('#first', 0);
      await startReader();
      await driver.actions().sendKeys(Key.ESCAPE).perform();
      await waitForPanelToBeRemoved();

      // Some sites do this instead of loading a new page.
      await runInPage(driver, () => {
        window.firstWord = undefined;
        document.body.replaceWith(document.body.cloneNode(true));
      });
      await select('#last', 0);
      assert.equal(await startReader(), 'This');
      const panel = await getPanel();
      const closeButton = await panel.findElement(
        By.css('.always-show button'),
      );
      assert.ok(await closeButton.isDisplayed());
    });

    test('closes when navigating back within a page', async () => {
      await openArticle();
      await runInPage(driver, () => {
        history.pushState(null, '', '#next');
      });
      await select('#first', 0);
      await startReader();

      await driver.navigate().back();
      await waitForPanelToBeRemoved();
    });

    test('is closed when returning to a page that was left while reading', async () => {
      await openArticle();
      await driver.get(new URL('article.html?2', import.meta.url).href);
      await select('#first', 0);
      await startReader();

      await driver.navigate().back();
      await driver.navigate().forward();
      // Only set if Firefox kept the page in memory, which is what this test is about.
      assert.ok(await runInPage(driver, () => window.firstWord));
      await waitForPanelToBeRemoved();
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

    // This is desktop Firefox with touch input and a small screen, not Firefox for Android.
    describe(
      'on a phone-sized touch screen',
      { skip: version !== 'stable' },
      () => {
        const DOWN: TouchAction = { type: 'pointerDown', button: 0 };
        const UP: TouchAction = { type: 'pointerUp', button: 0 };
        const moveTo = (x: number, y = 500): TouchAction => ({
          type: 'pointerMove',
          x,
          y,
        });

        beforeEach(async () => {
          await setViewport(driver, 360, 640);
          await openArticle();
          await select('#numbers', 0);
          await startReader();
        });

        function getWord() {
          return runInPage(driver, () => {
            const [range] = CSS.highlights.get('speed-reader-highlight') ?? [];
            return (range as Range).toString();
          });
        }

        async function getStatusImage() {
          const panel = await getPanel();
          return panel.findElement(By.css('button[title*="ause"] img'));
        }

        test('holds while touching and resumes on release', async () => {
          const status = await getStatusImage();
          await touch(driver, [moveTo(100), DOWN]);
          assert.equal(await status.getAttribute('class'), 'held');
          const heldWord = await getWord();

          await touch(driver, [UP]);
          assert.equal(await status.getAttribute('class'), '');
          await driver.wait(
            async () => (await getWord()) !== heldWord,
            TIMEOUT_MS,
          );
        });

        test('moves one word per swipe', async () => {
          await touch(driver, [moveTo(100), DOWN]);
          const heldWord = Number(await getWord());

          await touch(driver, [moveTo(170)]);
          assert.equal(Number(await getWord()), heldWord + 1);
          await touch(driver, [moveTo(100)]);
          assert.equal(Number(await getWord()), heldWord);
        });

        test('pauses and resumes on double tap', async () => {
          const status = await getStatusImage();
          const runningIcon = await status.getAttribute('src');

          await touch(driver, [moveTo(100), DOWN, UP, DOWN, UP]);
          assert.notEqual(await status.getAttribute('src'), runningIcon);
          await touch(driver, [DOWN, UP, DOWN, UP]);
          assert.equal(await status.getAttribute('src'), runningIcon);
        });

        test('taps a button without also starting a gesture', async () => {
          const status = await getStatusImage();
          const runningIcon = await status.getAttribute('src');
          const { x, y } = await status.getRect();

          await touch(driver, [moveTo(Math.ceil(x), Math.ceil(y)), DOWN]);
          assert.equal(await status.getAttribute('class'), '');
          await touch(driver, [UP]);
          await driver.wait(
            async () => (await status.getAttribute('src')) !== runningIcon,
            TIMEOUT_MS,
          );
        });
      },
    );
  });
}
