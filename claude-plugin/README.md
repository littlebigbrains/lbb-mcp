# Little Big Brain for Claude

Connect Claude to your Little Big Brain graph. Ask questions in plain words.
Search by meaning. Follow links between records with SPARQL. Add facts with
their evidence. Trace any answer back to the commit and the source it came from.

## What the plugin adds

- The Little Big Brain connector, hosted at `https://mcp.littlebigbrain.com`.
- The skill `lbb-remote`. It teaches Claude to read and change a graph. Claude
  inspects the graph first. It can search by meaning and query with SPARQL. It
  imports RDF or OWL and designs ontologies. It checks data against SHACL shapes
  and cites evidence.
- The skill `lbb-integrate`. It helps when you write code that stores facts in
  Little Big Brain. It covers the TypeScript and Python clients.

## Install

You need a Little Big Brain account. Create one at
https://cloud.littlebigbrain.com.

- **claude.ai and Claude Desktop.** Open **Customize**, then **Plugins**. Find
  Little Big Brain in **Discover** and select **Add**. Open the plugin's
  **Connectors** tab and connect Little Big Brain.
- **Claude Code.** Run `/plugin install little-big-brain`. Then run `/mcp` and
  sign in to Little Big Brain.

To try a local copy, clone https://github.com/littlebigbrains/lbb-mcp. From the
clone, run `claude --plugin-dir ./claude-plugin`.

## Sign in and first use

The connector uses OAuth. The first tool call opens a browser sign-in with your
Little Big Brain account. You never paste an API key into Claude.

If your account has no environment, the plugin creates one named Production
when it first connects. If your account has more than one environment, name
it in your request. Claude then passes it as the `environment` argument.

## Try it

- "What graphs and classes do I have in Little Big Brain?"
- "Search my graph for incidents that involve the billing service."
- "Import this Turtle file as a new graph, then check the data against its
  shapes."
- "Where does this answer come from? Show the evidence."

Claude loads the matching skill when your request fits it. In Claude Code you
can also call a skill by name, such as `/little-big-brain:lbb-remote`.

## Data and network

The plugin is text files. It has skills, a reference note, and one connector
entry. It runs no code on your computer, starts no local server, and holds no
credential.

Claude sends each tool call to `https://mcp.littlebigbrain.com`. Little Big
Brain operates that service. A call carries the tool name and the arguments
Claude writes for it. Examples are queries, search text, and graph names. Facts
and files you ask Claude to add travel the same way. The results return to Claude and
into your conversation.

The sign-in page is hosted by our identity provider, WorkOS. Claude holds the
access token it returns. The plugin stores no key or password.

Some features call a model service while they run. Search by meaning sends
selected text to an embedding service. A plain-words question sends its text
and the rows it needs to a model provider. Reranking does the same.
Section 4 of the privacy policy names the providers.

Little Big Brain keeps a usage record for each call. It names your account, the
tool, and the client. Facts you add stay in your graph until you remove them.
A call that deletes or removes data asks you to approve it first.

The plugin sends nothing to any other address.

- Privacy policy: https://littlebigbrain.com/privacy.html
- Documentation: https://docs.littlebigbrain.com/sdks/mcp/
- Contact: hello@littlebigbrain.com

## License

Apache-2.0. See [LICENSE](LICENSE).
