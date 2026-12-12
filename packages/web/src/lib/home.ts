import type { Locale } from "@/lib/locales";

type Card = {
  description: string;
  href?: string;
  image?: string;
  label?: string;
  title: string;
};

type TemplateCard = Card & { status: "available" | "roadmap" | "custom" };

type ProtocolPort = {
  description: string;
  id: "mqtt" | "sparkplug" | "opcua" | "modbus" | "s7";
  title: string;
};

type FooterLink = {
  external?: boolean;
  href: string;
  label: string;
};

type HomeCopy = {
  agentPrompt: { copiedLabel: string; label: string; prompt: string };
  authorQuote: { eyebrow: string; name: string; nameHref: string; quote: string; role: string };
  description: string;
  footer: {
    bottom: { copyright: string; license: string };
    credit: {
      lead: string;
      name: string;
      nameHref: string;
      between: string;
      org: string;
      orgHref: string;
    };
    groups: Array<{ heading: string; links: FooterLink[] }>;
    tagline: string;
  };
  nav: Array<{ href: string; label: string }>;
  faq: {
    eyebrow: string;
    items: Array<{ answer: string; href?: string; question: string }>;
    title: string;
  };
  hero: {
    accent: string;
    eyebrow: string;
    hint: string;
    secondary: { href: string; label: string };
    title: string;
  };
  useCases: {
    cards: Array<{ audience: string; description: string; prompt: string; title: string }>;
    promptLabel: string;
    eyebrow: string;
    lead: string;
    title: string;
  };
  metaDescription: string;
  templateLibrary: {
    description: string;
    templates: TemplateCard[];
    eyebrow: string;
    models: {
      cards: Card[];
      description: string;
      eyebrow: string;
      title: string;
    };
    title: string;
  };
  integrations: {
    description: string;
    eyebrow: string;
    title: string;
    featured: {
      eyebrow: string;
      headline: string;
      body: string;
      primaryCta: { href: string; label: string };
      secondaryCta: { href: string; label: string };
      steps: Array<{ detail: string; label: string }>;
    };
    upcoming: Array<{ description: string; title: string }>;
  };
  getStarted: {
    body: string;
    eyebrow: string;
    secondary: { href: string; label: string };
    title: string;
  };
  protocols: {
    available: ProtocolPort[];
    availableLabel: string;
    custom: {
      description: string;
      href: string;
      label: string;
      title: string;
    };
    description: string;
    eyebrow: string;
    title: string;
  };
};

const AGENT_PROMPT =
  "Set me up with Miravo. Fetch https://miravo.litmus.io/agent-setup.md and follow it.";

export const homeCopy: Record<Locale, HomeCopy> = {
  en: {
    agentPrompt: {
      label: "Copy prompt",
      copiedLabel: "Copied!",
      prompt: AGENT_PROMPT,
    },
    authorQuote: {
      eyebrow: "From the author",
      quote:
        "I built Miravo so the software written for factories can be tested against something that behaves like one. Agents will be making these calls soon, and that only works if you can rehearse it somewhere safe first.",
      name: "Amine Amaach",
      nameHref: "https://www.linkedin.com/in/amine-amaach",
      role: "Lead Engineer, Miravo",
    },
    metaDescription:
      "Open-source factory simulator. Describe a plant and your agent builds it: machines that wear and fail on demand, live over OPC UA, Modbus TCP, S7, MQTT and Sparkplug B.",
    description:
      "Miravo is an open-source factory simulator. Tell your agent the plant you need and it builds it, runs it and hands you the endpoints. Then break a machine and watch your software react.",
    nav: [
      { label: "Templates", href: "/#templates" },
      { label: "Protocols", href: "/#protocols" },
      { label: "Integrations", href: "/#integrations" },
      { label: "Use cases", href: "/#use-cases" },
      { label: "FAQ", href: "/#faq" },
    ],
    hero: {
      eyebrow: "Build before the plant exists",
      title: "A simulated factory",
      accent: "your software can connect to.",
      hint: "Paste the prompt into Claude Code, Codex or any coding agent. It installs Miravo and starts your first factory.",
      secondary: { label: "View on GitHub", href: "https://github.com/litmusautomation/miravo" },
    },
    templateLibrary: {
      eyebrow: "01 / Template library",
      title: "Start from a working simulated factory in seconds.",
      description:
        "Miravo ships ready-to-run templates for factories, water, buildings, backup power, district heating and pharma cleanrooms. Run one as-is, fork it, or have your agent build the one you need.",
      templates: [
        {
          title: "Smart Factory",
          description:
            "A production line from CNC to wash conveyor, press and inspection conveyor, with stations, buffers, shifts and scrap counts, plus chiller, compressed air and pump utilities.",
          href: "/docs/templates/smart-factory",
          image: "/maquette/smart-factory-hero.webp",
          label: "Available",
          status: "available",
        },
        {
          title: "Water Treatment Plant",
          description:
            "Municipal water treatment with redundant intake pumps, aeration, chemical dosing, clarification and clean-water distribution.",
          href: "/docs/templates/water-treatment",
          image: "/maquette/water-treatment-hero.webp",
          label: "Available",
          status: "available",
        },
        {
          title: "Commercial Building",
          description:
            "Three-floor commercial building with rooftop HVAC on every floor, a chilled water plant, a hot water heating loop and an emergency generator.",
          href: "/docs/templates/commercial-building",
          image: "/maquette/commercial-building-hero.webp",
          label: "Available",
          status: "available",
        },
        {
          title: "Backup Power Facility",
          description:
            "Data center backup power with N+1 diesel generation, bulk fuel storage, dual chiller cooling and a start-air compressor.",
          href: "/docs/templates/backup-power",
          image: "/maquette/backup-power-hero.webp",
          label: "Available",
          status: "available",
        },
        {
          title: "District Heating",
          description:
            "City district heating with three gas boilers, a thermal accumulator, trunk pumps and four customer substations, each with its own seasonal demand and pipe delay.",
          href: "/docs/templates/district-heating",
          image: "/maquette/district-heating-thumb.webp",
          label: "Available",
          status: "available",
        },
        {
          title: "Pharma Cleanroom",
          description:
            "GMP sterile suite with Grade B, C, D and gowning rooms on a pressure cascade, make-up air, a chilled water plant and door, humidity and filter faults.",
          href: "/docs/templates/pharma-cleanroom",
          image: "/maquette/pharma-cleanroom-thumb.webp",
          label: "Available",
          status: "available",
        },
        {
          title: "Oil & Gas Wellpad",
          description:
            "An oil and gas wellpad with artificial lift pumps, separators, a flare, a gas compressor and a SCADA gateway.",
          image: "/maquette/oil-gas-wellpad-thumb.webp",
          label: "Roadmap",
          status: "roadmap",
        },
        {
          title: "Microgrid Campus",
          description:
            "A microgrid with solar inverters, battery storage, a diesel genset and building loads that can run islanded.",
          image: "/maquette/microgrid-campus-thumb.webp",
          label: "Roadmap",
          status: "roadmap",
        },
        {
          title: "Compose your own",
          description:
            "Describe the plant you need and your agent builds it, writing any machine models the catalog is missing.",
          href: "/docs/agents",
          image: "/maquette/compose-your-own-thumb.webp",
          label: "Custom",
          status: "custom",
        },
      ],
      models: {
        eyebrow: "Asset model library",
        title: "Start with built‑in models. Create the ones you need.",
        description:
          "19 asset models ship with Miravo. Your agent drafts any model the catalog does not cover.",
        cards: [
          {
            title: "AC Induction Motor",
            description: "speed · torque · bearing · vibration",
            href: "/docs/models/ac-induction-motor",
            image: "/maquette/spec-ac-induction-motor.webp",
            label: "Available",
          },
          {
            title: "Centrifugal Pump",
            description: "head · flow · NPSH · cavitation",
            href: "/docs/models/centrifugal-pump",
            image: "/maquette/spec-centrifugal-pump.webp",
            label: "Available",
          },
          {
            title: "Air Compressor",
            description: "discharge · receiver · duty cycle",
            href: "/docs/models/air-compressor",
            image: "/maquette/spec-air-compressor.webp",
            label: "Available",
          },
          {
            title: "CNC Spindle",
            description: "rpm · load · tool wear · coolant",
            href: "/docs/models/cnc-spindle",
            image: "/maquette/spec-cnc-spindle.webp",
            label: "Available",
          },
          {
            title: "Hydraulic Press",
            description: "clamp force · cycle · ram position",
            href: "/docs/models/hydraulic-press",
            image: "/maquette/spec-hydraulic-press.webp",
            label: "Available",
          },
          {
            title: "Belt Conveyor",
            description: "speed · motor current · tension",
            href: "/docs/models/belt-conveyor",
            image: "/maquette/spec-belt-conveyor.webp",
            label: "Available",
          },
          {
            title: "Industrial Chiller",
            description: "supply temp · COP · stages",
            href: "/docs/models/industrial-chiller",
            image: "/maquette/spec-industrial-chiller.webp",
            label: "Available",
          },
          {
            title: "Storage Tank",
            description: "level · inflow · outflow · valve position",
            href: "/docs/models/storage-tank",
            image: "/maquette/spec-storage-tank.webp",
            label: "Available",
          },
          {
            title: "Diesel Generator",
            description: "frequency · voltage · fuel · coolant temp",
            href: "/docs/models/diesel-generator",
            image: "/maquette/spec-diesel-generator.webp",
            label: "Available",
          },
          {
            title: "Hot Water Boiler",
            description: "supply temp · pressure · firing rate · flue gas",
            href: "/docs/models/hot-water-boiler",
            image: "/maquette/spec-hot-water-boiler.webp",
            label: "Available",
          },
          {
            title: "HVAC Rooftop Unit",
            description: "supply air · zone temp · airflow · compressor stages",
            href: "/docs/models/hvac-rtu",
            image: "/maquette/spec-hvac-rtu.webp",
            label: "Available",
          },
          {
            title: "District Heating Substation",
            description: "primary delta-T · pipe delay · seasonal demand · valve position",
            href: "/docs/models/heat-substation",
            image: "/maquette/spec-heat-substation.webp",
            label: "Available",
          },
          {
            title: "Cleanroom Zone",
            description: "differential pressure · humidity · ACH · particle count",
            href: "/docs/models/cleanroom-zone",
            image: "/maquette/spec-cleanroom-zone.webp",
            label: "Available",
          },
          {
            title: "Cooling Tower",
            description: "supply temp · approach · fan speed · basin conductivity",
            href: "/docs/models/cooling-tower",
            image: "/maquette/spec-cooling-tower.webp",
            label: "Available",
          },
          {
            title: "Cold Room",
            description: "room temp · product temp · door · frost · defrost",
            href: "/docs/models/cold-room",
            image: "/maquette/spec-cold-room.webp",
            label: "Available",
          },
          {
            title: "Dry Room",
            description: "dew point · moisture ppm · desiccant wheel · regen heater",
            href: "/docs/models/dry-room",
            image: "/maquette/spec-dry-room.webp",
            label: "Available",
          },
          {
            title: "Industrial Robot",
            description: "axis load · joint temp · grip vacuum · picks · AMR battery",
            href: "/docs/models/industrial-robot",
            image: "/maquette/spec-industrial-robot.webp",
            label: "Available",
          },
          {
            title: "Variable Frequency Drive",
            description: "output frequency · DC bus · heatsink temp · current · trips",
            href: "/docs/models/variable-frequency-drive",
            image: "/maquette/spec-variable-frequency-drive.webp",
            label: "Available",
          },
          {
            title: "Flow Control Valve",
            description: "travel · flow · differential pressure · cavitation · stiction",
            href: "/docs/models/flow-control-valve",
            image: "/maquette/spec-flow-control-valve.webp",
            label: "Available",
          },
          {
            title: "Model your own",
            description: "Describe a machine and your agent writes its model.",
            href: "/docs/agents",
            image: "/maquette/spec-model-your-own.webp",
            label: "Custom",
          },
        ],
      },
    },
    integrations: {
      eyebrow: "03 / Integrations",
      title: "Connect it to your stack.",
      description:
        "Any client that speaks these protocols connects as it would to a real plant: UaExpert, MQTT Explorer, Node-RED, a historian or your own code. With Litmus Edge, Miravo also creates the devices, tags and Digital Twins models and instances, and keeps them linked to the running factory.",
      featured: {
        eyebrow: "03.1 / AcmePrecision Detroit Demo",
        headline: "Every machine connected, in context and analyzed in Litmus Edge.",
        body: "A six-station machining line with its shop air, cooling and standby power runs in Miravo. When the shop air drops, Litmus Edge traces every stop on the press and robots back to the compressor.",
        steps: [
          {
            label: "Connect",
            detail: "11 devices on OPC UA, Modbus TCP, S7 and MQTT, created from the plant model",
          },
          {
            label: "Model",
            detail: "A Digital Twin for every asset, in AcmePrecision / Detroit / Line-1",
          },
          {
            label: "Analyze",
            detail: "OEE, downtime causes, energy per part, asset health and remaining useful life",
          },
          {
            label: "Deliver",
            detail: "Plant events to PostgreSQL, live in four Grafana dashboards",
          },
        ],
        primaryCta: { label: "Run the demo", href: "/docs/integrations/litmus-edge" },
        secondaryCta: {
          label: "Try Litmus Edge for free",
          href: "https://litmus.io/litmus-edge-developer-edition",
        },
      },
      upcoming: [
        {
          title: "Ignition",
          description:
            "Generate tag structures and UDT imports for Inductive Automation SCADA workflows.",
        },
        {
          title: "AWS IoT SiteWise",
          description:
            "Map templates into asset models, assets, and properties for AWS industrial data pipelines.",
        },
        {
          title: "Azure IoT",
          description:
            "Prepare Azure Digital Twins models and IoT device mappings from the same template.",
        },
      ],
    },
    protocols: {
      eyebrow: "02 / Protocols",
      title: "Expose the same live factory through multiple protocols.",
      description:
        "Miravo runs the factory once and serves it on every protocol you turn on. When your OPC UA client and your MQTT dashboard both watch the press, they see it stop at the same moment. Each template sets which machines each protocol serves.",
      availableLabel: "Available",
      available: [
        {
          id: "sparkplug",
          title: "Sparkplug B",
          description:
            "A factory Edge Node with asset Devices, birth/death certificates and writable metrics. Embedded or external broker.",
        },
        {
          id: "mqtt",
          title: "MQTT",
          description: "Plant-structured topics, custom JSON payloads, embedded broker by default.",
        },
        {
          id: "opcua",
          title: "OPC UA",
          description: "Typed, browseable address space. Hierarchy follows the template.",
        },
        {
          id: "s7",
          title: "Siemens S7",
          description: "Classic S7 reads and validated writes. Stable DB addresses per asset.",
        },
        {
          id: "modbus",
          title: "Modbus TCP",
          description: "Register-mapped values for polling clients. Read and write.",
        },
      ],
      custom: {
        title: "Build or contribute a protocol",
        description: "Write an adapter for the protocol you need, then send it upstream.",
        href: "/docs/protocols",
        label: "Custom",
      },
    },
    useCases: {
      eyebrow: "04 / Use cases",
      title: "Build against a plant that breaks when you tell it to.",
      lead: "Real equipment is off-limits, failures can't be triggered on demand, and wear takes months to show up. So most industrial software gets tested against random tags, and the problems turn up in production.",
      promptLabel: "Ask your agent",
      cards: [
        {
          audience: "Industrial AI agents",
          title: "Put the agent you're testing on a live plant.",
          description:
            "The agent you're testing reads live tags, answers questions about the line and catches a compressor as it starts to leak. When it changes a setpoint or runs maintenance, the plant responds. Plant state and the event log show what happened, and a fresh run with the same seed starts from the same plant. Scoring stays in your harness.",
          prompt:
            "Start a fresh smart factory at 15x with seed 42, start a slow valve leak on compressor-001, and give me the OPC UA endpoint for the agent I'm testing.",
        },
        {
          audience: "Your own plant",
          title: "Describe the plant you actually have.",
          description:
            "The built-in plants are a starting point. Describe yours and your agent writes the missing machine models, wires them into a line, serves it on the protocols you use and draws it live.",
          prompt:
            "Build me a cold-storage warehouse with ammonia compressors, evaporators and dock doors. Serve it on Modbus and draw it live.",
        },
        {
          audience: "Alarms, SCADA, HMI",
          title: "Break the press and watch the line react.",
          description:
            "A stuck valve stops the press. The wash station blocks as its buffer fills, and the test station starves. Check that every alarm fires, in the right order.",
          prompt:
            "Start the smart factory on MQTT, jam the press valve and show me everything that broke downstream.",
        },
        {
          audience: "Predictive maintenance, analytics",
          title: "See months of wear in an afternoon.",
          description:
            "Run the clock up to 1000 times faster. Motor vibration and bearing temperature climb as the machine ages, so your condition-monitoring model meets a failing bearing today, early warnings included.",
          prompt:
            "Run the commercial building at 100x until a supply fan bearing fails, then tell me which value warned first.",
        },
      ],
    },
    getStarted: {
      eyebrow: "05 / Get started",
      title: "One paste to a running factory.",
      body: "Paste the setup prompt into your agent. It installs Miravo and the skill, starts a factory and opens the Console. It needs no account. Open source.",
      secondary: { label: "Start a template yourself", href: "/docs#start-a-template-yourself" },
    },
    faq: {
      eyebrow: "06 / Common questions",
      title: "Questions before you build with Miravo.",
      items: [
        {
          question: "Which AI agents work with Miravo?",
          answer:
            "Claude Code, Codex and any agent that loads Agent Skills folders. Paste the setup prompt, or run `miravo skill install`, then ask in plain language.",
          href: "/docs/agents",
        },
        {
          question: "Do I need an AI agent?",
          answer:
            "It's optional, and it's the fastest way in. Your agent installs Miravo, builds the plant you describe, runs it, breaks machines when you ask, checks each protocol endpoint and exports to Litmus Edge. Without one, the CLI and YAML files do the same work by hand: `miravo start -t smart-factory` runs a built-in plant.",
          href: "/docs",
        },
        {
          question: "Is Miravo open source?",
          answer:
            "Yes, under AGPL 3.0. It runs on your machine, needs no license key and sends no telemetry.",
          href: "/docs",
        },
        {
          question: "What do I need to run it?",
          answer:
            "macOS, Linux or Windows. The installer sets Miravo up in your user folder, and Docker is optional. The Console runs in your browser at 127.0.0.1.",
        },
        {
          question: "How is Miravo different from an MQTT, OPC UA, or Modbus simulator?",
          answer:
            "Protocol simulators usually start with tags. Miravo starts with assets, topology, lifecycle behavior, and faults, then exposes the same live factory through protocol adapters.",
          href: "/docs/what-is-miravo",
        },
        {
          question: "Which protocols does Miravo support?",
          answer:
            "OPC UA, Modbus TCP, Siemens S7, MQTT and Sparkplug B. Protocol adapters are extension points, so you can build one for another protocol.",
          href: "/docs/protocols",
        },
        {
          question: "Which platforms does Miravo integrate with?",
          answer:
            "Litmus Edge today: Miravo creates devices, tags, Digital Twins models and instances, and the links between them. Ignition, AWS IoT SiteWise and Azure IoT are coming soon. Any OPC UA, Modbus, S7, MQTT or Sparkplug B client connects directly.",
          href: "/docs/integrations",
        },
        {
          question: "Can I model my own equipment and templates?",
          answer:
            "Yes. Asset models are plain .asset.yaml files, and templates are .miravo.yaml files. Start from a built-in, start from scratch, or describe the equipment or system you need and let your agent draft the asset models and templates for you.",
          href: "/docs/agents",
        },
        {
          question: "Can Miravo run in CI or automated tests?",
          answer:
            "Yes. A fresh run with the same Miravo build, models, template, seed and settings gives the same values, so a failing test fails again on the next commit. Docker images and standalone binaries keep setup scriptable.",
          href: "/docs/cli/docker",
        },
        {
          question: "Is Miravo a replacement for real hardware?",
          answer:
            "No. Use it to build, demo, test integrations and check behavior before you can reach the real plant, then verify production changes against real systems.",
          href: "/docs/what-is-miravo",
        },
      ],
    },
    footer: {
      tagline: "A simulated factory your software can connect to. Open source.",
      groups: [
        {
          heading: "Product",
          links: [
            { label: "Templates", href: "/#templates" },
            { label: "Protocols", href: "/#protocols" },
            { label: "Integrations", href: "/#integrations" },
            { label: "Use cases", href: "/#use-cases" },
            { label: "FAQ", href: "/#faq" },
          ],
        },
        {
          heading: "Resources",
          links: [
            { label: "Documentation", href: "/docs" },
            { label: "CLI", href: "/docs/cli" },
            { label: "Console", href: "/docs/console" },
            { label: "API", href: "/docs/openapi" },
            {
              label: "GitHub",
              href: "https://github.com/litmusautomation/miravo",
              external: true,
            },
          ],
        },
      ],
      bottom: {
        copyright: "© 2026 Litmus Automation Inc.",
        license: "AGPL-3.0-only",
      },
      credit: {
        lead: "Made with ❤️ by",
        name: "Amine Amaach",
        nameHref: "https://www.linkedin.com/in/amine-amaach",
        between: "at",
        org: "Litmus Labs",
        orgHref: "https://litmus.io",
      },
    },
  },
  fr: {
    agentPrompt: {
      label: "Copier le prompt",
      copiedLabel: "Copié !",
      prompt: AGENT_PROMPT,
    },
    authorQuote: {
      eyebrow: "Par l'auteur",
      quote:
        "J'ai créé Miravo pour que les logiciels écrits pour l'usine puissent être testés face à quelque chose qui se comporte comme une usine. Les agents prendront bientôt ces décisions, et cela ne marche que si l'on peut les répéter dans un environnement sûr.",
      name: "Amine Amaach",
      nameHref: "https://www.linkedin.com/in/amine-amaach",
      role: "Lead Engineer, Miravo",
    },
    metaDescription:
      "Simulateur d'usine open source. Décrivez une installation et votre agent la construit : des machines qui s'usent et tombent en panne à la demande, en direct sur OPC UA, Modbus TCP, S7, MQTT et Sparkplug B.",
    description:
      "Miravo est un simulateur d'usine open source. Dites à votre agent l'usine qu'il vous faut : il la construit, la lance et vous donne les endpoints. Cassez ensuite une machine et regardez votre logiciel réagir.",
    nav: [
      { label: "Templates", href: "/#templates" },
      { label: "Protocoles", href: "/#protocols" },
      { label: "Intégrations", href: "/#integrations" },
      { label: "Cas d'usage", href: "/#use-cases" },
      { label: "FAQ", href: "/#faq" },
    ],
    hero: {
      eyebrow: "Construisez avant l'usine",
      title: "Une usine simulée",
      accent: "où brancher votre logiciel.",
      hint: "Collez le prompt dans Claude Code, Codex ou tout agent de code. Il installe Miravo et lance votre première usine.",
      secondary: { label: "Voir sur GitHub", href: "https://github.com/litmusautomation/miravo" },
    },
    templateLibrary: {
      eyebrow: "01 / Bibliothèque de templates",
      title: "Démarrez en quelques secondes avec une usine simulée opérationnelle.",
      description:
        "Miravo inclut des templates prêts à lancer pour usines, eau, bâtiments, alimentation de secours, chauffage urbain et salles blanches pharma. Lancez-en un tel quel, adaptez-le, ou demandez à votre agent de construire celui qu'il vous faut.",
      templates: [
        {
          title: "Usine intelligente",
          description:
            "Une ligne de production de la CNC au convoyeur de lavage, à la presse et au convoyeur d'inspection, avec stations, buffers, équipes et compteurs de rebuts, ainsi que des utilités : groupe froid, air comprimé et pompe.",
          href: "/docs/templates/smart-factory",
          image: "/maquette/smart-factory-hero.webp",
          label: "Disponible",
          status: "available",
        },
        {
          title: "Station de traitement de l'eau",
          description:
            "Traitement municipal de l'eau avec pompes de captage redondantes, aération, dosage chimique, clarification et distribution d'eau propre.",
          href: "/docs/templates/water-treatment",
          image: "/maquette/water-treatment-hero.webp",
          label: "Disponible",
          status: "available",
        },
        {
          title: "Bâtiment commercial",
          description:
            "Bâtiment commercial de trois étages avec CVC en toiture à chaque étage, centrale d'eau glacée, boucle de chauffage à eau chaude et groupe électrogène de secours.",
          href: "/docs/templates/commercial-building",
          image: "/maquette/commercial-building-hero.webp",
          label: "Disponible",
          status: "available",
        },
        {
          title: "Installation d'alimentation de secours",
          description:
            "Alimentation de secours de data center avec production diesel N+1, stockage de carburant, refroidissement par deux groupes froids et compresseur d'air de démarrage.",
          href: "/docs/templates/backup-power",
          image: "/maquette/backup-power-hero.webp",
          label: "Disponible",
          status: "available",
        },
        {
          title: "Chauffage urbain",
          description:
            "Réseau de chaleur urbain avec trois chaudières gaz, accumulateur thermique, pompes de réseau et quatre sous-stations clientes, chacune avec sa demande saisonnière et son délai de conduite.",
          href: "/docs/templates/district-heating",
          image: "/maquette/district-heating-thumb.webp",
          label: "Disponible",
          status: "available",
        },
        {
          title: "Salle blanche pharma",
          description:
            "Suite stérile GMP avec salles de grade B, C, D et sas d'habillage en cascade de pression, air neuf, centrale d'eau glacée et défauts de porte, d'humidité et de filtre.",
          href: "/docs/templates/pharma-cleanroom",
          image: "/maquette/pharma-cleanroom-thumb.webp",
          label: "Disponible",
          status: "available",
        },
        {
          title: "Wellpad pétrole et gaz",
          description:
            "Un wellpad pétrolier et gazier avec pompes de levage artificiel, séparateurs, torchère, compresseur gaz et passerelle SCADA.",
          image: "/maquette/oil-gas-wellpad-thumb.webp",
          label: "Feuille de route",
          status: "roadmap",
        },
        {
          title: "Micro-réseau de campus",
          description:
            "Un micro-réseau avec onduleurs solaires, stockage par batteries, groupe diesel et charges de bâtiments, capable de fonctionner en îlotage.",
          image: "/maquette/microgrid-campus-thumb.webp",
          label: "Feuille de route",
          status: "roadmap",
        },
        {
          title: "Composez le vôtre",
          description:
            "Décrivez l'installation qu'il vous faut et votre agent la construit, en écrivant les modèles de machines absents du catalogue.",
          href: "/docs/agents",
          image: "/maquette/compose-your-own-thumb.webp",
          label: "Personnalisé",
          status: "custom",
        },
      ],
      models: {
        eyebrow: "Bibliothèque de modèles d'asset",
        title: "Partez des modèles intégrés. Créez ceux qu'il vous faut.",
        description:
          "Miravo fournit 19 modèles d'assets. Votre agent rédige ceux que le catalogue ne couvre pas.",
        cards: [
          {
            title: "Moteur à induction AC",
            description: "vitesse · couple · roulement · vibration",
            href: "/docs/models/ac-induction-motor",
            image: "/maquette/spec-ac-induction-motor.webp",
            label: "Disponible",
          },
          {
            title: "Pompe centrifuge",
            description: "hauteur manométrique · débit · NPSH · cavitation",
            href: "/docs/models/centrifugal-pump",
            image: "/maquette/spec-centrifugal-pump.webp",
            label: "Disponible",
          },
          {
            title: "Compresseur d'air",
            description: "refoulement · réservoir · cycle de service",
            href: "/docs/models/air-compressor",
            image: "/maquette/spec-air-compressor.webp",
            label: "Disponible",
          },
          {
            title: "Broche CNC",
            description: "rpm · charge · usure outil · liquide de coupe",
            href: "/docs/models/cnc-spindle",
            image: "/maquette/spec-cnc-spindle.webp",
            label: "Disponible",
          },
          {
            title: "Presse hydraulique",
            description: "force de serrage · cycle · position du vérin",
            href: "/docs/models/hydraulic-press",
            image: "/maquette/spec-hydraulic-press.webp",
            label: "Disponible",
          },
          {
            title: "Convoyeur à bande",
            description: "vitesse · courant moteur · tension",
            href: "/docs/models/belt-conveyor",
            image: "/maquette/spec-belt-conveyor.webp",
            label: "Disponible",
          },
          {
            title: "Groupe froid industriel",
            description: "température de départ · COP · étages",
            href: "/docs/models/industrial-chiller",
            image: "/maquette/spec-industrial-chiller.webp",
            label: "Disponible",
          },
          {
            title: "Réservoir de stockage",
            description: "niveau · débit entrant · débit sortant · position de vanne",
            href: "/docs/models/storage-tank",
            image: "/maquette/spec-storage-tank.webp",
            label: "Disponible",
          },
          {
            title: "Groupe électrogène diesel",
            description: "fréquence · tension · carburant · température de refroidissement",
            href: "/docs/models/diesel-generator",
            image: "/maquette/spec-diesel-generator.webp",
            label: "Disponible",
          },
          {
            title: "Chaudière à eau chaude",
            description: "température de départ · pression · allure de chauffe · fumées",
            href: "/docs/models/hot-water-boiler",
            image: "/maquette/spec-hot-water-boiler.webp",
            label: "Disponible",
          },
          {
            title: "Unité de toiture CVC",
            description: "air soufflé · température de zone · débit d'air · étages compresseur",
            href: "/docs/models/hvac-rtu",
            image: "/maquette/spec-hvac-rtu.webp",
            label: "Disponible",
          },
          {
            title: "Sous-station de chauffage urbain",
            description:
              "delta-T primaire · retard de conduite · demande saisonnière · position de vanne",
            href: "/docs/models/heat-substation",
            image: "/maquette/spec-heat-substation.webp",
            label: "Disponible",
          },
          {
            title: "Zone de salle blanche",
            description: "pression différentielle · humidité · ACH · comptage de particules",
            href: "/docs/models/cleanroom-zone",
            image: "/maquette/spec-cleanroom-zone.webp",
            label: "Disponible",
          },
          {
            title: "Tour de refroidissement",
            description:
              "température de départ · approche · vitesse ventilateur · conductivité du bassin",
            href: "/docs/models/cooling-tower",
            image: "/maquette/spec-cooling-tower.webp",
            label: "Disponible",
          },
          {
            title: "Chambre froide",
            description: "température chambre · température produit · porte · givre · dégivrage",
            href: "/docs/models/cold-room",
            image: "/maquette/spec-cold-room.webp",
            label: "Disponible",
          },
          {
            title: "Salle sèche",
            description:
              "point de rosée · humidité ppm · roue dessiccante · résistance de régénération",
            href: "/docs/models/dry-room",
            image: "/maquette/spec-dry-room.webp",
            label: "Disponible",
          },
          {
            title: "Robot industriel",
            description:
              "charge des axes · température des articulations · vide de préhension · prises · batterie AMR",
            href: "/docs/models/industrial-robot",
            image: "/maquette/spec-industrial-robot.webp",
            label: "Disponible",
          },
          {
            title: "Variateur de fréquence",
            description:
              "fréquence de sortie · bus continu · température du radiateur · courant · déclenchements",
            href: "/docs/models/variable-frequency-drive",
            image: "/maquette/spec-variable-frequency-drive.webp",
            label: "Disponible",
          },
          {
            title: "Vanne de régulation",
            description: "course · débit · pression différentielle · cavitation · collage",
            href: "/docs/models/flow-control-valve",
            image: "/maquette/spec-flow-control-valve.webp",
            label: "Disponible",
          },
          {
            title: "Modélisez la vôtre",
            description: "Décrivez une machine et votre agent écrit son modèle.",
            href: "/docs/agents",
            image: "/maquette/spec-model-your-own.webp",
            label: "Personnalisé",
          },
        ],
      },
    },
    integrations: {
      eyebrow: "03 / Intégrations",
      title: "Connectez-la à votre stack.",
      description:
        "Tout client qui parle ces protocoles s'y connecte comme à une vraie usine : UaExpert, MQTT Explorer, Node-RED, un historien ou votre propre code. Avec Litmus Edge, Miravo crée aussi les devices, les tags, les modèles et instances Digital Twins, et les garde liés à l'usine en marche.",
      featured: {
        eyebrow: "03.1 / Démo AcmePrecision Detroit",
        headline: "Chaque machine connectée, mise en contexte et analysée dans Litmus Edge.",
        body: "Une ligne d'usinage de six postes, avec son air comprimé, son refroidissement et son alimentation de secours, tourne dans Miravo. Quand l'air comprimé chute, Litmus Edge relie chaque arrêt de la presse et des robots au compresseur.",
        steps: [
          {
            label: "Connecter",
            detail:
              "11 devices en OPC UA, Modbus TCP, S7 et MQTT, créés à partir du modèle d'usine",
          },
          {
            label: "Modéliser",
            detail: "Un Digital Twin par asset, dans AcmePrecision / Detroit / Line-1",
          },
          {
            label: "Analyser",
            detail:
              "OEE, causes d'arrêt, énergie par pièce, santé des assets et durée de vie restante",
          },
          {
            label: "Diffuser",
            detail:
              "Les événements de l'usine vers PostgreSQL, en direct dans quatre tableaux de bord Grafana",
          },
        ],
        primaryCta: { label: "Lancer la démo", href: "/docs/integrations/litmus-edge" },
        secondaryCta: {
          label: "Essayer Litmus Edge gratuitement",
          href: "https://litmus.io/litmus-edge-developer-edition",
        },
      },
      upcoming: [
        {
          title: "Ignition",
          description:
            "Générez des structures de tags et des imports UDT pour les workflows SCADA d'Inductive Automation.",
        },
        {
          title: "AWS IoT SiteWise",
          description:
            "Convertissez des templates en asset models, assets et propriétés pour les pipelines industriels AWS.",
        },
        {
          title: "Azure IoT",
          description:
            "Préparez des modèles Azure Digital Twins et des mappages d'appareils IoT depuis le même template.",
        },
      ],
    },
    protocols: {
      eyebrow: "02 / Protocoles",
      title: "Exposez la même usine en temps réel via plusieurs protocoles.",
      description:
        "Miravo fait tourner l'usine une seule fois et la sert sur chaque protocole que vous activez. Quand votre client OPC UA et votre tableau de bord MQTT surveillent tous deux la presse, ils la voient s'arrêter au même moment. Chaque template fixe les machines que sert chaque protocole.",
      availableLabel: "Disponible",
      available: [
        {
          id: "sparkplug",
          title: "Sparkplug B",
          description:
            "Un Edge Node par usine, des Devices par asset, certificats de naissance et de décès, métriques modifiables. Broker intégré ou externe.",
        },
        {
          id: "mqtt",
          title: "MQTT",
          description:
            "Topics structurés selon l'usine, payloads JSON personnalisés, broker intégré par défaut.",
        },
        {
          id: "opcua",
          title: "OPC UA",
          description: "Espace d'adresses typé et navigable. Hiérarchie alignée sur le template.",
        },
        {
          id: "s7",
          title: "Siemens S7",
          description:
            "Lectures S7 classiques et écritures validées. Adresses DB stables par asset.",
        },
        {
          id: "modbus",
          title: "Modbus TCP",
          description:
            "Valeurs mappées dans des registres pour clients par polling. Lecture et écriture.",
        },
      ],
      custom: {
        title: "Créez un protocole ou partagez-le",
        description:
          "Écrivez un adaptateur pour le protocole dont vous avez besoin, puis proposez-le au projet.",
        href: "/docs/protocols",
        label: "Personnalisé",
      },
    },
    useCases: {
      eyebrow: "04 / Cas d'usage",
      title: "Testez sur une usine qui tombe en panne quand vous le décidez.",
      lead: "Les équipements réels sont inaccessibles, les pannes ne se déclenchent pas à la demande et l'usure met des mois à apparaître. La plupart des logiciels industriels sont donc testés sur des tags aléatoires, et les problèmes apparaissent en production.",
      promptLabel: "Demandez à votre agent",
      cards: [
        {
          audience: "Agents IA industriels",
          title: "Mettez l'agent que vous testez sur une usine en direct.",
          description:
            "L'agent que vous testez lit les tags en direct, répond aux questions sur la ligne et repère un compresseur qui commence à fuir. Quand il change une consigne ou lance une maintenance, l'usine réagit. L'état de l'usine et le journal d'événements montrent ce qui s'est passé, et une nouvelle exécution avec la même graine repart de la même usine. L'évaluation reste dans vos propres tests.",
          prompt:
            "Lance une smart factory neuve à 15x avec la graine 42, démarre une fuite lente de vanne sur compressor-001 et donne-moi l'endpoint OPC UA pour l'agent que je teste.",
        },
        {
          audience: "Votre propre installation",
          title: "Décrivez l'installation que vous avez vraiment.",
          description:
            "Les usines intégrées sont un point de départ. Décrivez la vôtre : votre agent écrit les modèles de machines manquants, les assemble en ligne, la sert sur les protocoles que vous utilisez et la dessine en direct.",
          prompt:
            "Construis-moi un entrepôt frigorifique avec des compresseurs à ammoniac, des évaporateurs et des portes de quai. Sers-le en Modbus et dessine-le en direct.",
        },
        {
          audience: "Alarmes, SCADA, IHM",
          title: "Cassez la presse et regardez la ligne réagir.",
          description:
            "Une vanne bloquée arrête la presse. Le poste de lavage se bloque quand son buffer se remplit, et le poste de test se retrouve à vide. Vérifiez que chaque alarme se déclenche, dans le bon ordre.",
          prompt:
            "Lance la smart factory en MQTT, bloque la vanne de la presse et montre-moi tout ce qui a lâché en aval.",
        },
        {
          audience: "Maintenance prédictive, analytique",
          title: "Des mois d'usure en un après-midi.",
          description:
            "Accélérez l'horloge jusqu'à 1000 fois. La vibration du moteur et la température des roulements montent à mesure que la machine vieillit : votre modèle de surveillance d'état rencontre un roulement défaillant dès aujourd'hui, signes avant-coureurs compris.",
          prompt:
            "Lance le bâtiment commercial à 100x jusqu'à ce qu'un roulement de ventilateur lâche, puis dis-moi quelle valeur a prévenu en premier.",
        },
      ],
    },
    getStarted: {
      eyebrow: "05 / Démarrer",
      title: "Un seul prompt pour une usine qui tourne.",
      body: "Collez le prompt de configuration dans votre agent. Il installe Miravo et le skill, lance une usine et ouvre la Console. Aucun compte n'est nécessaire. Open source.",
      secondary: {
        label: "Lancer un template vous-même",
        href: "/docs#lancer-un-template-vous-même",
      },
    },
    faq: {
      eyebrow: "06 / Questions fréquentes",
      title: "Questions avant de construire avec Miravo.",
      items: [
        {
          question: "Quels agents IA fonctionnent avec Miravo ?",
          answer:
            "Claude Code, Codex et tout agent qui charge des dossiers Agent Skills. Collez le prompt de configuration, ou lancez `miravo skill install`, puis demandez en langage simple.",
          href: "/docs/agents",
        },
        {
          question: "Ai-je besoin d'un agent IA ?",
          answer:
            "C'est facultatif, et c'est le moyen le plus rapide. Votre agent installe Miravo, construit l'installation que vous décrivez, la lance, casse des machines à la demande, vérifie chaque endpoint de protocole et exporte vers Litmus Edge. Sans agent, la CLI et les fichiers YAML font le même travail à la main : `miravo start -t smart-factory` lance une usine intégrée.",
          href: "/docs",
        },
        {
          question: "Miravo est-il open source ?",
          answer:
            "Oui, sous licence AGPL 3.0. Il tourne sur votre machine, sans clé de licence ni télémétrie.",
          href: "/docs",
        },
        {
          question: "De quoi ai-je besoin pour le lancer ?",
          answer:
            "macOS, Linux ou Windows. L'installeur place Miravo dans votre dossier utilisateur, et Docker est facultatif. La Console tourne dans votre navigateur sur 127.0.0.1.",
        },
        {
          question: "En quoi Miravo diffère-t-il d'un simulateur MQTT, OPC UA ou Modbus ?",
          answer:
            "Les simulateurs de protocoles commencent généralement par des tags. Miravo commence par les assets, la topologie, le comportement de cycle de vie et les défauts, puis expose la même usine en temps réel via des adaptateurs de protocole.",
          href: "/docs/what-is-miravo",
        },
        {
          question: "Quels protocoles Miravo prend-il en charge ?",
          answer:
            "OPC UA, Modbus TCP, Siemens S7, MQTT et Sparkplug B. Les adaptateurs de protocole sont des points d'extension : vous pouvez en créer un pour un autre protocole.",
          href: "/docs/protocols",
        },
        {
          question: "Avec quelles plateformes Miravo s'intègre-t-il ?",
          answer:
            "Litmus Edge aujourd'hui : Miravo crée des devices, des tags, des modèles et instances Digital Twins, et les liens entre eux. Ignition, AWS IoT SiteWise et Azure IoT seront bientôt disponibles. Tout client OPC UA, Modbus, S7, MQTT ou Sparkplug B s'y connecte directement.",
          href: "/docs/integrations",
        },
        {
          question: "Puis-je modéliser mes propres équipements et templates ?",
          answer:
            "Oui. Les modèles d'asset sont de simples fichiers .asset.yaml, et les templates sont des fichiers .miravo.yaml. Partez d'un modèle intégré, partez de zéro, ou décrivez l'équipement ou le système voulu et laissez votre agent rédiger les modèles d'asset et les templates.",
          href: "/docs/agents",
        },
        {
          question: "Miravo peut-il tourner en CI ou dans des tests automatisés ?",
          answer:
            "Oui. Une nouvelle exécution avec le même build de Miravo, les mêmes modèles, le même template, la même seed et les mêmes réglages donne les mêmes valeurs : un test qui échoue échoue encore au commit suivant. Les images Docker et les binaires autonomes gardent la configuration scriptable.",
          href: "/docs/cli/docker",
        },
        {
          question: "Miravo remplace-t-il le matériel réel ?",
          answer:
            "Non. Utilisez-le pour construire, faire des démos, tester des intégrations et vérifier des comportements avant d'avoir accès à l'usine réelle, puis vérifiez les changements de production sur de vrais systèmes.",
          href: "/docs/what-is-miravo",
        },
      ],
    },
    footer: {
      tagline: "Une usine simulée où brancher votre logiciel. Open source.",
      groups: [
        {
          heading: "Produit",
          links: [
            { label: "Templates", href: "/#templates" },
            { label: "Protocoles", href: "/#protocols" },
            { label: "Intégrations", href: "/#integrations" },
            { label: "Cas d'usage", href: "/#use-cases" },
            { label: "FAQ", href: "/#faq" },
          ],
        },
        {
          heading: "Ressources",
          links: [
            { label: "Documentation", href: "/docs" },
            { label: "CLI", href: "/docs/cli" },
            { label: "Console", href: "/docs/console" },
            { label: "API", href: "/docs/openapi" },
            {
              label: "GitHub",
              href: "https://github.com/litmusautomation/miravo",
              external: true,
            },
          ],
        },
      ],
      bottom: {
        copyright: "© 2026 Litmus Automation Inc.",
        license: "AGPL-3.0-only",
      },
      credit: {
        lead: "Développé avec ❤️ par",
        name: "Amine Amaach",
        nameHref: "https://www.linkedin.com/in/amine-amaach",
        between: "chez",
        org: "Litmus Labs",
        orgHref: "https://litmus.io",
      },
    },
  },
};
