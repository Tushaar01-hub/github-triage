"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const google_1 = require("@ai-sdk/google");
const ai_1 = require("ai");
async function main() {
    const { text } = await (0, ai_1.generateText)({
        model: (0, google_1.google)("gemini-4-hydrogen"),
        prompt: 'What is plant-based milk?',
    });
    console.log(text);
}
main().catch(console.error);
//# sourceMappingURL=main.js.map