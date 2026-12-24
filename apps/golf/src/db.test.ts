import { expect } from "@open-wc/testing";
import { get_DB } from "./db";
import { authClient } from "./features/auth/auth-client";

describe("Golf local-work acquisition", () => {
  it("keeps local work anonymous through login and account changes", async () => {
    const storedIdentity = authClient.getStoredUserID.bind(authClient);
    const storedToken = authClient.getToken.bind(authClient);
    let identity: string | null = null;
    authClient.getStoredUserID = async () => identity;
    authClient.getToken = async () => null;
    const guest = await get_DB();
    const key = crypto.randomUUID();
    try {
      await guest.table("shot_types").set(key, { name: "Local putt" });
      await authClient.logout();
      identity = "user-a";
      const afterSignIn = await get_DB();
      expect(await afterSignIn.table("user_settings").get("db_owner_user_id")).to.equal(
        undefined,
      );
      expect((await afterSignIn.table("shot_types").get(key))?.name).to.equal("Local putt");
      await authClient.logout();
      identity = "user-b";
      expect((await (await get_DB()).table("shot_types").get(key))?.name).to.equal(
        "Local putt",
      );
    } finally {
      authClient.getStoredUserID = storedIdentity;
      authClient.getToken = storedToken;
      await guest.close();
    }
  });
});
