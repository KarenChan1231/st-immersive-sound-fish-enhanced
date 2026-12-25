/* Ported from upstream st-immersive-sound-fish-enhanced v4.0.1 (22ec303)
 * Original bundled module: utils/roll-processor.js. Adapted only for standalone ESM imports/exports.
 */

const CHARSET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const DEFAULT_SEED_MAX = 1e5;
const DEFAULT_STRING_LENGTH = 8;
const ROLL_PATTERN = /\{\{roll\s+(?:1d)?(\d+)\}\}/gi;
const RANDOM_PATTERN = /\{\{random::([^}]+)\}\}/gi;
function createSeededRandom(seed) {
  let s = seed;
  return function() {
    let t = s += 1831565813;
    t = Math.imul(t ^ t >>> 15, t | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
function seededRandomString(seed, length = DEFAULT_STRING_LENGTH) {
  const random = createSeededRandom(seed);
  let result = "";
  for (let i = 0; i < length; i++) {
    const index = Math.floor(random() * CHARSET.length);
    result += CHARSET[index];
  }
  return result;
}
function processRollInContent(content) {
  if (content == null || typeof content !== "string" || content === "") {
    return content;
  }
  let result = content.replace(RANDOM_PATTERN, (_match, optionsStr) => {
    const options = optionsStr.split("::");
    if (options.length === 0) return "";
    const idx = Math.floor(Math.random() * options.length);
    return options[idx];
  });
  result = result.replace(ROLL_PATTERN, (_match, seedMaxStr) => {
    let seedMax = parseInt(seedMaxStr, 10);
    if (Number.isNaN(seedMax) || seedMax <= 0) {
      seedMax = DEFAULT_SEED_MAX;
    }
    const seed = Math.floor(Math.random() * (seedMax + 1));
    return seededRandomString(seed);
  });
  return result;
}
function processRollPlaceholders(messages) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return messages;
  }
  return messages.map((message) => {
    if (!message || typeof message !== "object") {
      return message;
    }
    if (typeof message.content === "string") {
      return {
        ...message,
        content: processRollInContent(message.content)
      };
    }
    if (Array.isArray(message.content)) {
      return {
        ...message,
        content: message.content.map((part) => {
          if (part && part.type === "text" && typeof part.text === "string") {
            return {
              ...part,
              text: processRollInContent(part.text)
            };
          }
          return part;
        })
      };
    }
    return message;
  });
}
export { createSeededRandom, seededRandomString, processRollInContent, processRollPlaceholders };
