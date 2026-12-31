# Security

## Report a problem

Found a way to get past Guard, or a bug that could hurt a user? Please **do not open a public issue**. Report it privately: on GitHub, open the **Security** tab of this repository and click **Report a vulnerability**.

Please include the message or the server that shows the problem, your system, and the output of `mcp-guard --version`.

Only the newest version gets fixes.

## What counts as a security problem

Yes, please report:

- a tool call that breaks a `deny`, `allow` or `paths` rule and is still passed along
- a tool on the `ask` list that runs without your yes, or a question that does not show what will really run
- a changed or added tool that Guard does not notice
- a server that gets an environment variable that you did not allow
- a way for a server to read or change Guard's own files through Guard
- a way for another user of the same computer to talk to the model helper
- a secret of a kind that Guard knows, but that still ends up in the log or reaches the AI

Already known, so a normal issue is fine:

- a new trick text that the AI model does not notice. No model catches everything
- a harmless tool or answer that is flagged

## What Guard can't do

Guard checks messages. It does not put the server in a sandbox: a server is a normal program with your rights, and it can read files and use the internet without telling Guard. See "Known limits" in the [README](README.md#known-limits).
