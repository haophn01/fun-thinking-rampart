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
};

/** What the answer block's one button says once the steps are showing. */
export const CHECK_AGAIN_LABEL = 'I did it. Check again';
