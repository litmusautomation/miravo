import { feedSvg } from "../geometry/feed";
import { Markup, useMarkup } from "./markup";

function FeedConveyor({ intro }: { readonly intro: number }) {
  return <Markup html={useMarkup(feedSvg)} intro={intro} />;
}

export { FeedConveyor };
