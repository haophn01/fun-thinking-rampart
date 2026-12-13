import type { StepsId } from '@rampart/api/contract';

/**
 * The "Show me how" steps for each thing the status page can ask for, in plain numbered steps.
 * The api names the steps (`StepsId`); the words live here. No technical word appears in them:
 * the screens' words are the ones Windows itself shows.
 */
export const SHOW_ME_HOW: Readonly<Record<StepsId, readonly string[]>> = {
  'network-private': [
    'On the computer Rampart is on, open Settings (the gear in the Start menu).',
    'Choose “Network & internet”.',
    'Choose “Wi-Fi” or “Ethernet”, whichever this computer uses, then choose your network’s name.',
    'Under “Network profile type”, choose “Private network”.',
    'Come back here and press “I did it. Check again”.',
  ],
  'bitlocker-on': [
    'Sign in to the computer Rampart is on as an administrator.',
    'Click Start, type “BitLocker”, and open “Manage BitLocker”. (On Windows Home, open Settings, then “Privacy & security”, then “Device encryption”, and turn it on there.)',
    'Next to the drive that holds Rampart’s data (usually C:), choose “Turn on BitLocker”.',
    'Answer the questions. When it asks where to keep the recovery key, save it to a USB stick or print it, and keep that somewhere safe, not on this computer.',
    'Let it finish. You can keep working while it does.',
    'Come back here and press “I did it. Check again”.',
  ],
  'backup-drive': [
    'On the computer Rampart is on, plug in the USB drive your backups go to. If your backups go to a folder on another computer, make sure that computer is on and connected.',
    'Open File Explorer and choose “This PC”. The drive should show there. If it says it is full, delete files you no longer need from it, or plug in a different drive.',
    'To use a different drive or folder, open “Backups” in the menu at the top of this page and press “Change”.',
    'Come back here and press “I did it. Check again”.',
  ],
  'update-install': [
    'On the computer Rampart is on, press “Check for updates” on this page, then open the link it shows.',
    'On that page, download the Setup file for Windows.',
    'Check that the download is the real one. The page lists a SHA-256 code for the file. Your helper can compare it with the code of the file you downloaded.',
    'Double-click the Setup file you downloaded, answer “Yes” when Windows asks, and follow the steps. Rampart makes a backup first, and puts the old version back if anything goes wrong.',
    'When it finishes, come back here and press “I did it. Check again”.',
  ],
  'update-failed': [
    'The last update did not finish, so Rampart went back to the version you had before. You can keep using Rampart.',
    'Nothing is lost. You do not need to do anything right now.',
    'Ask the person who helps you with Rampart to look at what happened. The notes they need are under “Details for your IT helper” at the bottom of this page.',
    'When you have read this, press “OK, got it”.',
  ],
  'antivirus-on': [
    'On the computer Rampart is on, click Start, type “Windows Security”, and open it. Choose “Virus & threat protection”.',
    'If it names another antivirus, such as Norton, open that one from the Start menu and turn its protection on (Norton calls it “Auto-Protect”). If its subscription has run out, renew it, or ask the person who helps you.',
    'If Windows Security is your antivirus, choose “Manage settings” under “Virus & threat protection settings”, and turn on “Real-time protection”.',
    'Rampart only asks your antivirus about each file. It never changes your antivirus or its settings.',
    'Come back here and press “I did it. Check again”.',
  ],
};

/** What the answer block's one button says once the steps are showing. */
/** The one button on a rolled-back update: it hides the problem until the next one. */
export const DISMISS_LABEL = 'OK, got it';

export const CHECK_AGAIN_LABEL = 'I did it. Check again';
