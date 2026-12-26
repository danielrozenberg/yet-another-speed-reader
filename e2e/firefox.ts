/// <reference types="node" />

import { fileURLToPath } from 'node:url';

import firefox from 'selenium-webdriver/firefox';

const EXTENSION_ID = 'yet-another-speed-reader@firefox.danielrozenberg.com';

// The parts of Firefox's internals that are used here. They only exist inside of runInFirefox().
declare const ChromeUtils: {
  importESModule(url: 'resource://gre/modules/ExtensionParent.sys.mjs'): {
    ExtensionParent: {
      GlobalManager: { getExtension(id: string): object };
      apiManager: {
        global: {
          browserActionFor(extension: object): {
            triggerAction(browserWindow: object): void;
          };
        };
      };
    };
  };
};
declare const Services: {
  wm: { getMostRecentWindow(type: string): object };
};
declare const WebExtensionPolicy: {
  getByID(id: string): { getURL(path: string): string };
};

// @types/selenium-webdriver does not have this method yet. Firefox 140 cannot load the scripts of an extension that is
// installed with the older installAddon().
interface ExtensionInstaller {
  installWebExtension(
    path: string,
    options: { permanent: boolean },
  ): Promise<unknown>;
}

/** Starts Firefox with the built extension. The version is a number, "esr" or "stable"; Selenium downloads it. */
export async function startFirefox(version: string): Promise<firefox.Driver> {
  const options = new firefox.Options().addArguments('-headless');
  options.setBrowserVersion(version);
  options.enableBidi();

  const driver = firefox.Driver.createSession(
    options,
    new firefox.ServiceBuilder()
      // Needed to reach the toolbar, which is outside of the web page.
      .addArguments('--allow-system-access')
      .build(),
  );

  try {
    await (driver as unknown as ExtensionInstaller).installWebExtension(
      fileURLToPath(new URL('../dist', import.meta.url)),
      { permanent: false },
    );
  } catch (error) {
    await driver.quit();
    throw error;
  }
  return driver;
}

/**
 * Runs the function in the web page. Only its source code is sent to the browser, so it can use its arguments and
 * browser globals, but nothing else from the test. It also cannot contain named functions, because tsx adds a call to a
 * helper of its own to those.
 */
export async function runInPage<Args extends unknown[], Result>(
  driver: firefox.Driver,
  fn: (...args: Args) => Result,
  ...args: Args
): Promise<Result> {
  return driver.executeScript<Result>(fn, ...args);
}

/** Like runInPage(), but runs with full access to the internals of Firefox. */
async function runInFirefox<Args extends unknown[], Result>(
  driver: firefox.Driver,
  fn: (...args: Args) => Result,
  ...args: Args
): Promise<Result> {
  await driver.setContext(firefox.Context.CHROME);
  try {
    return await runInPage(driver, fn, ...args);
  } finally {
    await driver.setContext(firefox.Context.CONTENT);
  }
}

/** Clicks the toolbar button. This uses Firefox internals, since WebDriver has no command for it. */
export async function clickToolbarButton(driver: firefox.Driver) {
  await runInFirefox(
    driver,
    (extensionId) => {
      const { ExtensionParent } = ChromeUtils.importESModule(
        'resource://gre/modules/ExtensionParent.sys.mjs',
      );
      const extension = ExtensionParent.GlobalManager.getExtension(extensionId);
      ExtensionParent.apiManager.global
        .browserActionFor(extension)
        .triggerAction(Services.wm.getMostRecentWindow('navigator:browser'));
    },
    EXTENSION_ID,
  );
}

export async function openOptionsPage(driver: firefox.Driver) {
  const url = await runInFirefox(
    driver,
    (extensionId) =>
      WebExtensionPolicy.getByID(extensionId).getURL('options.html'),
    EXTENSION_ID,
  );
  await driver.get(url);
}

async function sendBidiCommand(
  driver: firefox.Driver,
  method: string,
  params: object,
) {
  const bidi = await driver.getBidi();
  const response = (await bidi.send({ method, params })) as {
    type: string;
    message?: string;
  };
  if (response.type === 'error') {
    throw new Error(`${method} failed: ${response.message ?? ''}`);
  }
}

export async function setViewport(
  driver: firefox.Driver,
  width: number,
  height: number,
) {
  await sendBidiCommand(driver, 'browsingContext.setViewport', {
    context: await driver.getWindowHandle(),
    viewport: { width, height },
  });
}

export type TouchAction =
  | { type: 'pointerMove'; x: number; y: number }
  | { type: 'pointerDown' | 'pointerUp'; button: 0 };

/** Performs actions with one finger, which stays down between calls until it is lifted with "pointerUp". */
export async function touch(driver: firefox.Driver, actions: TouchAction[]) {
  await sendBidiCommand(driver, 'input.performActions', {
    context: await driver.getWindowHandle(),
    actions: [
      {
        type: 'pointer',
        id: 'finger',
        parameters: { pointerType: 'touch' },
        actions,
      },
    ],
  });
}
