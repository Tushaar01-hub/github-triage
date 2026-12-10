import "dotenv/config";
import { generateText, tool, stepCountIs } from "ai";
import { google } from "@ai-sdk/google";
import { z } from "zod";

async function main() {
  const result = await generateText({
    model: google("gemini-3.5-flash-lite"), // use a model name that works on your AI Studio key
    tools: {
      getWeather: tool({
        description: "does stuff",
        inputSchema: z.object({
          city: z.string().describe("Name of the city, e.g. Delhi"),
        }),
        execute: async ({ city }) => {
          console.log(`>>> TOOL RAN with city = ${city}`);
          return { city, temperatureC: 24, condition: "sunny" };
        },
      }),
    },
    stopWhen: stepCountIs(2),
    prompt: "What's the weather in Delhi? Answer in one sentence.",
    //prompt: "",
    abortSignal: AbortSignal.timeout(30000), // give up after 30 seconds
maxRetries: 0,                           // don't hide errors behind silent retries
  });

  console.log("FINAL ANSWER:", result.text);
  console.log("NUMBER OF STEPS:", result.steps.length);
  console.log("TOKENS USED:", result.usage);

  result.steps.forEach((step, i) => {
    console.log(`--- step ${i + 1} ---`);
    console.log("text:", step.text);
    console.log("tool calls:", JSON.stringify(step.toolCalls));
    console.log("tool results:", JSON.stringify(step.toolResults));
  });
}

main().catch(console.error);