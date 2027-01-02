import { Link } from "@tanstack/react-router";
import { UserX } from "lucide-react";
import { EmptyState } from "@/components/state/StateViews";
import { buttonVariants } from "@roadmapper/ui/components/ui/button";

// ワークスペースから外された人に、内容の代わりに出す。
export function WorkspaceRemoved({ name }: { name: string }) {
  return (
    <div className="mx-auto w-full max-w-lg wrap-anywhere">
      <EmptyState
        titleAs="h1"
        icon={<UserX />}
        title="このワークスペースのメンバーではなくなりました"
        description={`「${name}」は開けません。あなたのGoogle Driveに保存できた内容は、そのまま残っています。共有していなかった変更は、他のメンバーには届きません。`}
        action={
          <Link to="/workspaces" className={buttonVariants({ size: "lg" })}>
            ワークスペースの一覧へ
          </Link>
        }
      />
    </div>
  );
}
