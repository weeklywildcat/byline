import { request, type FullConfig } from "@playwright/test";
import { markWelcomeSeen } from "./helpers";

/** Sign everyone in once: two sign-ins to one account at the same moment can drop one of the sessions. */
export default async function setup(config: FullConfig) {
  const baseURL = config.projects[0]!.use.baseURL!;
  const people: Record<string, { token: string; id: number }> = {};
  for (const name of ["maya", "jordan", "sam"]) {
    const context = await request.newContext({ baseURL });
    const response = await context.post("/api/users/login", { headers: { Origin: baseURL }, data: { email: `${name}@example.test`, password: "collab-fixture-password" } });
    if (!response.ok()) throw new Error(`Could not sign in as ${name}: ${await response.text()}`);
    const { token, user } = await response.json() as { token: string; user: { id: number } };
    await markWelcomeSeen(context, { Authorization: `JWT ${token}`, Origin: baseURL });
    people[name] = { token, id: user.id };
    await context.dispose();
  }
  process.env.BYLINE_COLLAB_PEOPLE = JSON.stringify(people);
}
