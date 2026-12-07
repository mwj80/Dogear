/**
 * P141: the built-in avatars kids can pick (no uploads, nothing hosted elsewhere). Each is an emoji
 * drawn by the device on a coloured circle; the key is what is stored in children.avatar.
 */
export const AVATARS = [
  { key: "fox", emoji: "🦊", label: "Fox" },
  { key: "owl", emoji: "🦉", label: "Owl" },
  { key: "panda", emoji: "🐼", label: "Panda" },
  { key: "frog", emoji: "🐸", label: "Frog" },
  { key: "lion", emoji: "🦁", label: "Lion" },
  { key: "unicorn", emoji: "🦄", label: "Unicorn" },
  { key: "octopus", emoji: "🐙", label: "Octopus" },
  { key: "penguin", emoji: "🐧", label: "Penguin" },
  { key: "rocket", emoji: "🚀", label: "Rocket" },
  { key: "robot", emoji: "🤖", label: "Robot" },
  { key: "dragon", emoji: "🐲", label: "Dragon" },
  { key: "cat", emoji: "🐱", label: "Cat" },
  { key: "dog", emoji: "🐶", label: "Dog" },
  { key: "rabbit", emoji: "🐰", label: "Rabbit" },
  { key: "turtle", emoji: "🐢", label: "Turtle" },
  { key: "whale", emoji: "🐳", label: "Whale" },
  { key: "butterfly", emoji: "🦋", label: "Butterfly" },
  { key: "star", emoji: "⭐", label: "Star" },
  { key: "rainbow", emoji: "🌈", label: "Rainbow" },
  { key: "dino", emoji: "🦖", label: "Dinosaur" },
  { key: "bear", emoji: "🐻", label: "Bear" },
  { key: "koala", emoji: "🐨", label: "Koala" },
  { key: "tiger", emoji: "🐯", label: "Tiger" },
  { key: "alien", emoji: "👽", label: "Alien" }
] as const;

export function avatarByKey(key: string | null | undefined) {
  return AVATARS.find((a) => a.key === key) ?? null;
}

export function isAvatarKey(key: string) {
  return AVATARS.some((a) => a.key === key);
}
