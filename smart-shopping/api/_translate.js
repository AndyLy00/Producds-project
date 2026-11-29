// Translating a published recipe (api/feed.js, action "translate") with Google's Gemini API.
//
// Only what everyone can already read in the feed is sent: the recipe's name, ingredient names
// and steps; never an email or anything else about the author. On Gemini's free tier Google may
// use what is sent to improve its products, which is why nothing private goes there.
//
// Every translation is kept (collection "translations", one per post and language) and made
// again only after the author changes the recipe. A daily cap keeps the app within the free
// quota; past it, the button says to try again tomorrow.
//
// Settings on Vercel: GEMINI_API_KEY (from Google AI Studio), optionally GEMINI_MODEL. The default
// is the "lite" model: it answers in about a second, while the full Flash model thinks for longer
// than a person would wait (it did not answer in 45 seconds when tried).
import { HttpError } from "./_lib.js";

const NAMES = { ru: "Russian", en: "English", ro: "Romanian" };
const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models";

export const translationEnabled = () => Boolean(process.env.GEMINI_API_KEY);

function prompt(post, to) {
  return [
    `Translate this cooking recipe from ${NAMES[post.lang] ?? "its language"} into ${NAMES[to]}.`,
    "Keep the meaning, quantities, numbers and times exactly. Translate ingredient names as a cook would name them in that language.",
    "Return the same number of ingredients and steps, in the same order. Do not add anything.",
    "",
    JSON.stringify({ name: post.name, ingredients: post.ingredients.map((ingredient) => ingredient.name), steps: post.steps.map((step) => step.text) }),
  ].join("\n");
}

const schema = {
  type: "OBJECT",
  properties: {
    name: { type: "STRING" },
    ingredients: { type: "ARRAY", items: { type: "STRING" } },
    steps: { type: "ARRAY", items: { type: "STRING" } },
  },
  required: ["name", "ingredients", "steps"],
};

const text = (value, max) => (typeof value === "string" ? value.trim().slice(0, max) : "");

// Asks Gemini; anything it answers that does not fit the recipe is refused rather than shown.
export async function translateRecipe(post, to) {
  const model = process.env.GEMINI_MODEL || "gemini-flash-lite-latest";
  let response;
  try {
    response = await fetch(`${ENDPOINT}/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt(post, to) }] }],
        generationConfig: { temperature: 0.2, responseMimeType: "application/json", responseSchema: schema },
      }),
      signal: AbortSignal.timeout(25_000),
    });
  } catch (error) {
    console.error("Gemini", error);
    throw new HttpError(502, "Не удалось перевести. Попробуйте позже.");
  }
  if (!response.ok) {
    console.error("Gemini", response.status, (await response.text()).slice(0, 500));
    throw new HttpError(response.status === 429 ? 429 : 502, response.status === 429 ? "Переводов сегодня слишком много. Попробуйте завтра." : "Не удалось перевести. Попробуйте позже.");
  }
  let answer;
  try {
    const result = await response.json();
    answer = JSON.parse(result.candidates?.[0]?.content?.parts?.[0]?.text ?? "null");
  } catch {
    answer = null;
  }
  const fits = answer && typeof answer === "object" && Array.isArray(answer.ingredients) && Array.isArray(answer.steps)
    && answer.ingredients.length === post.ingredients.length && answer.steps.length === post.steps.length && text(answer.name, 120);
  if (!fits) throw new HttpError(502, "Не удалось перевести. Попробуйте позже.");
  return {
    name: text(answer.name, 120),
    ingredients: answer.ingredients.map((name, index) => text(name, 200) || post.ingredients[index].name),
    steps: answer.steps.map((step, index) => text(step, 1000) || post.steps[index].text),
  };
}
