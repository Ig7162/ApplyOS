/** Plans and starter files used without any AI provider, and the starter download's layout. Pure and deterministic. */
import type { ProjectIdea } from "./skill-plan";

interface Template {
  idea: ProjectIdea;
  files: Readonly<Record<string, string>>;
}

const CI = (steps: string) => `name: ci
on: [push]
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      # ${steps}
`;

const template = (title: string, goal: string, steps: string[], repoContents: string[], demo: string, files: Record<string, string>): Template => ({
  idea: { title, goal, steps, repoContents, demo },
  files,
});

const TEMPLATES: Readonly<Record<string, Template>> = {
  Azure: template(
    "Deploy a small API to Azure",
    "Take a small web API (an existing one if it fits) and run it on Azure, described as code and deployed by a pipeline, so that the whole setup can be recreated and removed again.",
    ["Create a free Azure account and set a spending alert", "Containerize or package the API and run it locally", "Describe the resources in a Bicep file under infra/", "Deploy by hand once with the Azure CLI", "Add a GitHub Actions job that deploys on push", "Add a health endpoint and check the logs in Azure", "Write down how to tear everything down"],
    ["The API source", "infra/ with the Bicep files", "A workflow that builds and deploys", "A README with setup and teardown steps"],
    "Open the live health endpoint, push a small change and show the pipeline deploying it.",
    { "infra/main.bicep": "// Describe the Azure resources for this project here.\n", ".github/workflows/ci.yml": CI("Add build, test and Azure deploy steps here"), "src/.gitkeep": "" },
  ),
  AWS: template(
    "Serverless endpoint on AWS",
    "Build a small serverless API on AWS with stored data, described as code, so that it can be deployed and removed with one command.",
    ["Create an AWS account and set a billing alarm", "Write one function and test it locally", "Define the function, API and table as code under infra/", "Deploy and call the endpoint", "Store and read a record", "Give the function only the permissions it needs", "Write down how to delete the stack"],
    ["Function source", "infra/ with the templates", "Tests for the function", "A README with deploy and teardown steps"],
    "Send a request that stores a record, then one that reads it back, and show the function logs.",
    { "infra/template.yaml": "# Describe the AWS resources for this project here.\n", ".github/workflows/ci.yml": CI("Add test and deploy steps here"), "src/.gitkeep": "" },
  ),
  Docker: template(
    "Containerize a project",
    "Package an existing app and its database so that anyone can start the whole thing with a single command.",
    ["Write a Dockerfile for the app", "Add a .dockerignore", "Use a multi-stage build and a non-root user", "Add a compose file with the database", "Add a health check", "Build the image in a GitHub Actions workflow", "Document the one command that starts it"],
    ["Dockerfile and .dockerignore", "A compose file", "A workflow that builds the image"],
    "Clone into an empty folder, run the compose command and use the app.",
    { Dockerfile: "# Build the app image here.\n", "compose.yaml": "# Define the app and its services here.\nservices: {}\n", ".github/workflows/ci.yml": CI("Build the image here") },
  ),
  Kubernetes: template(
    "Run an app on a local Kubernetes cluster",
    "Deploy a containerized app to a local cluster with its configuration, health checks and a safe rolling update.",
    ["Install kind or minikube", "Build the app image and load it into the cluster", "Write a Deployment and a Service under k8s/", "Move settings into a ConfigMap and a Secret", "Add readiness and liveness probes", "Do a rolling update and a rollback", "Write down every command used"],
    ["k8s/ with the manifests", "Dockerfile", "A README with the commands"],
    "Delete a pod and show it being replaced, then roll out a new version and roll it back.",
    { "k8s/deployment.yaml": "# Deployment and Service for the app go here.\n", Dockerfile: "# Build the app image here.\n" },
  ),
  "React Native": template(
    "Small mobile companion app",
    "Build a mobile app with two or three screens that reads from an API and keeps something on the device for offline use.",
    ["Create the app with Expo", "Build a list screen and a detail screen", "Fetch data from an API", "Handle loading, empty and error states", "Cache the last result on the device", "Add one component test", "Record a short screen capture"],
    ["App source", "A test", "A README with screenshots and how to run it"],
    "Run it on a phone, turn on airplane mode and show the cached list.",
    { "app/.gitkeep": "", ".github/workflows/ci.yml": CI("Install, type check and test here") },
  ),
  Angular: template(
    "Angular dashboard over a small API",
    "Build a two-page Angular app with routing, a form with validation and data loaded from a service.",
    ["Create the app with the Angular CLI", "Add routes for a list and a detail page", "Load data through a service", "Add a form with validation", "Handle loading and error states", "Write tests for the service and one component", "Deploy the static build"],
    ["App source", "Tests", "A README with the live link"],
    "Add an item through the form and show it in the list.",
    { "src/app/.gitkeep": "", ".github/workflows/ci.yml": CI("Install, test and build here") },
  ),
  GraphQL: template(
    "GraphQL API for a small data set",
    "Expose a small data set through a GraphQL schema with queries, a mutation and no repeated database round trips.",
    ["Write the schema first", "Add resolvers for the queries", "Add a mutation with input validation", "Batch nested lookups", "Return useful errors", "Test the resolvers", "Add example queries to the README"],
    ["The schema file", "Resolvers and tests", "Example queries"],
    "Run a nested query and a mutation in a GraphQL explorer.",
    { "schema.graphql": "# Define the types, queries and mutations here.\n", "src/.gitkeep": "" },
  ),
  Golang: template(
    "Small HTTP service in Go",
    "Write a small JSON service in Go using the standard library, with tests and graceful shutdown.",
    ["Work through the official tour", "Set up a module and an HTTP server", "Add create and list endpoints", "Validate input and return clear errors", "Add table-driven tests", "Shut down gracefully on a signal", "Run vet and tests in a workflow"],
    ["cmd/ and internal/ source", "Tests", "A workflow"],
    "Start the server and exercise the endpoints with curl.",
    { "cmd/server/main.go": "package main\n\n// Start the HTTP server here.\nfunc main() {}\n", ".github/workflows/ci.yml": CI("Set up Go, then run go vet and go test") },
  ),
  Rust: template(
    "Command line tool in Rust",
    "Write a command line tool that reads a file, summarizes it and handles bad input without crashing.",
    ["Work through the first chapters of the official book", "Create the project with cargo", "Parse the arguments", "Read and parse the input", "Return errors with Result instead of panicking", "Add tests", "Run fmt, clippy and tests in a workflow"],
    ["src/ and tests", "A sample input file", "A workflow"],
    "Run it on the sample file and on a broken one.",
    { "src/main.rs": "// The tool starts here.\nfn main() {}\n", ".github/workflows/ci.yml": CI("Run cargo fmt, clippy and test") },
  ),
  Kafka: template(
    "Event pipeline with Kafka",
    "Run Kafka locally, publish events from one service and process them in another that can restart without losing or repeating work.",
    ["Start a broker with a compose file", "Create a topic with several partitions", "Write a producer", "Write a consumer in a consumer group", "Commit offsets after processing", "Make processing safe to repeat", "Send bad messages to a second topic"],
    ["compose file", "Producer and consumer source", "A README explaining the delivery guarantees"],
    "Stop the consumer, publish events, start it again and show that it catches up.",
    { "compose.yaml": "# Define the Kafka broker here.\nservices: {}\n", "producer/.gitkeep": "", "consumer/.gitkeep": "" },
  ),
  Terraform: template(
    "Small infrastructure with Terraform",
    "Describe a tiny piece of cloud infrastructure with variables and outputs, and create and destroy it from the command line.",
    ["Install Terraform and pick a free-tier provider", "Write one resource and apply it", "Add variables and outputs", "Keep state files out of git", "Move repeated parts into a module", "Check formatting and validity in a workflow", "Destroy everything"],
    ["infra/ with the configuration", "An example variables file", "A workflow"],
    "Run a plan, apply it, show the resource and destroy it.",
    { "infra/main.tf": "# Define the resources here.\n", ".github/workflows/ci.yml": CI("Run terraform fmt -check and validate") },
  ),
  Redis: template(
    "Caching and rate limiting with Redis",
    "Add a cache and a request limit to a small API, and show what happens when Redis is unavailable.",
    ["Run Redis with a compose file", "Cache one slow lookup with an expiry", "Clear the entry when the data changes", "Limit requests per client", "Decide what happens when Redis is down", "Test both behaviors", "Document the key names"],
    ["API source and tests", "compose file", "A README with the key design"],
    "Call the slow endpoint twice, then pass the request limit.",
    { "compose.yaml": "# Define Redis here.\nservices: {}\n", "src/.gitkeep": "" },
  ),
};

const generic = (skill: string): Template =>
  template(
    `A small working project with ${skill}`,
    `Build something small but complete that depends on ${skill} for its main job, ideally as an addition to a project that already exists, with tests and clear run instructions.`,
    [`Read the official getting started guide for ${skill}`, "Pick one small, useful feature and write it down", "Get the smallest version running", "Finish the feature", "Handle the obvious failure cases", "Add tests and a workflow that runs them", "Write the README and record a demo"],
    ["Source and tests", "A workflow that runs the tests", "A README with run instructions"],
    "Run it from a clean clone and walk through the feature.",
    { "src/.gitkeep": "", "tests/.gitkeep": "", ".github/workflows/ci.yml": CI("Install and test here") },
  );

const templateFor = (skill: string): Template => TEMPLATES[skill] ?? generic(skill);

/** `projectName` ties the idea to something the user already has. */
export function templateIdea(skill: string, projectName?: string): ProjectIdea {
  const { idea } = templateFor(skill);
  if (!projectName) return idea;
  const note = ` If it fits, build on the existing project "${projectName.replace(/[<>[\]()]/g, "").slice(0, 60)}".`;
  return { ...idea, goal: `${idea.goal}${note}` };
}

export const starterLayout = (skill: string): Readonly<Record<string, string>> => templateFor(skill).files;

export function starterFiles(input: { skill: string; idea: ProjectIdea; fullName: string; year: number; company?: string }): { path: string; content: string }[] {
  const { skill, idea, fullName, year } = input;
  const company = input.company?.replace(/[\r\n<>[\]()`*_#|]+/g, " ").trim();
  const readme = [
    `# ${idea.title}`,
    "",
    idea.goal,
    "",
    ...(company ? [`Built to explore ${company}'s problem space.`, ""] : []),
    "## Checklist",
    "",
    ...idea.steps.map((s) => `- [ ] ${s}`),
    "",
    "## What the finished repo should contain",
    "",
    ...idea.repoContents.map((s) => `- ${s}`),
    "",
    "## Demo",
    "",
    `Suggested: ${idea.demo}`,
    "",
    "_To do: add your own notes, screenshots or a recording here._",
    "",
  ].join("\n");
  const license = `MIT License

Copyright (c) ${year} ${fullName.replace(/[\r\n]+/g, " ").trim()}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;
  const ignore = ["node_modules/", "dist/", "build/", "target/", ".env", ".env.*", "!.env.example", "*.log", ".DS_Store", "*.tfstate*", ".terraform/", ""].join("\n");
  return [
    { path: "README.md", content: readme },
    { path: ".gitignore", content: ignore },
    { path: "LICENSE", content: license },
    ...Object.entries(starterLayout(skill)).map(([path, content]) => ({ path, content })),
  ];
}
