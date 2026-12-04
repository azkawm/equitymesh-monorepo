import { AgentDemo } from "@/components/landing/agent-demo";
import { CapabilityStrip } from "@/components/landing/capability-strip";
import { DeveloperSection } from "@/components/landing/developer-section";
import { FinalCta } from "@/components/landing/final-cta";
import { FirstTrade } from "@/components/landing/first-trade";
import { Footer } from "@/components/landing/footer";
import { Fragmentation } from "@/components/landing/fragmentation";
import { Hero } from "@/components/landing/hero";
import { Navigation } from "@/components/landing/navigation";
import { Participation } from "@/components/landing/participation";
import { PolicyInspector } from "@/components/landing/policy-inspector";
import { ProtocolFlow } from "@/components/landing/protocol-flow";

export default function Home() {
  return (
    <>
      <Navigation />
      <main id="main">
        <Hero />
        <CapabilityStrip />
        <Fragmentation />
        <ProtocolFlow />
        <AgentDemo />
        <FirstTrade />
        <PolicyInspector />
        <Participation />
        <DeveloperSection />
        <FinalCta />
      </main>
      <Footer />
    </>
  );
}
