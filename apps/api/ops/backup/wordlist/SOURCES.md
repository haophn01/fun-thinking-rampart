# The Recovery Sheet's wordlist

`eff-large.txt` is the EFF large wordlist for passphrases, kept byte for byte as published: 7,776
lines of five dice digits, a tab and one word, each line ending in a line feed. Rampart reads only
the words. `sheet.ts` refuses to start if the file's SHA-256 is not the one below, and
`sheet.test.ts › the Recovery Sheet code is six words from the pinned list` checks it.

| Field        | Value                                                                                               |
| ------------ | --------------------------------------------------------------------------------------------------- |
| File         | `eff-large.txt`                                                                                     |
| Source       | <https://www.eff.org/files/2016/07/18/eff_large_wordlist.txt>                                       |
| About it     | <https://www.eff.org/deeplinks/2016/07/new-wordlists-random-passphrases>                            |
| Downloaded   | 2026-12-03                                                                                          |
| SHA-256      | `addd35536511597a02fa0a9ff1e5284677b8883b83e986e43f15a3db996b903e`                                  |
| Licence      | Creative Commons Attribution 3.0 United States (CC BY 3.0 US)                                       |
| Licence text | <https://creativecommons.org/licenses/by/3.0/us/>                                                   |
| Attribution  | "EFF Large Wordlist for Passphrases" by the Electronic Frontier Foundation, CC BY 3.0 US, unchanged |

The licence asks that the attribution travel with copies of the list. Rampart's notices (the
cui-and-open sprint) carry the attribution line above.
