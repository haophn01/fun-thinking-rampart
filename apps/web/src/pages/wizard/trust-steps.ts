/** The kinds of computer that can use Rampart, in the order they are offered. */
export const COMPUTER_KINDS = ['windows', 'mac', 'ios', 'android', 'this-only'] as const;
export type ComputerKind = (typeof COMPUTER_KINDS)[number];

/** What each kind's choice says. */
export const COMPUTER_LABELS: Readonly<Record<ComputerKind, string>> = {
  windows: 'Windows',
  mac: 'Mac',
  ios: 'iPhone or iPad',
  android: 'Android',
  'this-only': 'Only this computer',
};

/** Which download a kind needs: the Windows file, the shared file, or none. */
export const COMPUTER_DOWNLOADS: Readonly<Record<ComputerKind, 'windows' | 'other' | null>> = {
  windows: 'windows',
  mac: 'other',
  ios: 'other',
  android: 'other',
  'this-only': null,
};

/** What the trust response gives the steps to name. */
export interface TrustFacts {
  /** What other computers open, such as `https://SHOP-PC`. */
  address: string;
  windowsFile: string;
  otherFile: string;
}

/** The line shown for "Only this computer", instead of steps. */
export const THIS_ONLY_NOTE =
  'Nothing to set up. Rampart works on this computer already. You can add other computers any time from the Status page.';

/**
 * Plain numbered steps for each kind of computer. They name the screens each system itself
 * shows, in the words it uses, and none of the technical words: the technical detail is under
 * "Details for your IT helper".
 */
export function trustSteps(kind: ComputerKind, facts: TrustFacts): string[] {
  const { address, windowsFile, otherFile } = facts;
  switch (kind) {
    case 'windows':
      return [
        'Press “Download for Windows” and save the file. Your browser may ask whether to keep this file; choose Keep. If you aren’t on that computer, send the file to it by email, on a USB stick or in a shared folder.',
        `On the Windows computer, double-click the file ${windowsFile}. Windows shows “Open File - Security Warning” and says the publisher could not be verified. Choose “Run”. If Windows says it protected your PC, choose “More info”, then “Run anyway”.`,
        'A second box, “Security Warning”, asks whether to add Rampart to this computer. Choose “Yes”.',
        `Open ${address} in your browser. A padlock next to the address means it worked.`,
      ];
    case 'mac':
      return [
        'Press “Download for Mac” and save the file. If you aren’t on that Mac, send the file to it by email or AirDrop.',
        `Double-click the file ${otherFile}. Keychain Access opens.`,
        'If it asks which keychain, choose “System” and click “Add”. Type the password you use to sign in to the Mac.',
        'In Keychain Access, choose “System” on the left and look for the new entry. Search for “Local Authority” if you can’t see it.',
        'Double-click the entry, open the “Trust” list, and set the first line to “Always Trust”. Close the window and type your password again.',
        `Open ${address} in your browser. A padlock next to the address means it worked.`,
      ];
    case 'ios':
      return [
        `On the iPhone or iPad, get the file ${otherFile}: press “Download for iPhone or iPad” in Safari, or send the file to it by email or AirDrop. The first time, Safari may warn about the address. That’s expected: choose “Show Details”, then “visit this website”.`,
        'When it asks, choose “Allow”.',
        'Open Settings. Near the top, tap “Profile Downloaded”, then “Install”, and type your passcode.',
        'Open Settings, then “General”, then “About”. Scroll to the bottom and tap the line about trust settings. Turn on the switch next to the name with “Local Authority” in it.',
        `Open ${address} in Safari. It should open without a warning.`,
      ];
    case 'android':
      return [
        `On the Android phone or tablet, get the file ${otherFile}: press “Download for Android”, or send the file to it by email or a USB cable, and save it.`,
        'Open Settings and type “install” in the search box.',
        'Choose the line about installing from storage. It may sit under “Security” or “Privacy”.',
        'If it asks what you are installing, choose the one that mentions an authority. If a warning appears, choose “Install anyway”.',
        'Pick the file you saved.',
        `Open ${address} in your browser. A padlock next to the address means it worked.`,
      ];
    case 'this-only':
      return [];
  }
}
