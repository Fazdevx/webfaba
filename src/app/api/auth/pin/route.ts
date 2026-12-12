import { handlePin } from "../../../../lib/authRoutes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return handlePin(request);
}
