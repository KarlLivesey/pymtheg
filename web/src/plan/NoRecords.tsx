// SPDX-License-Identifier: MIT
import type { ComponentProps } from "react";
import { SaveButton } from "../SaveButton";
import { Empty } from "../ui/Empty";
import { EmptyThen, type Offers } from "../ui/EmptyThen";

/** A plan without records: what one is, and the way to the first. */
export const NoRecords = ({
  past,
  ...button
}: ComponentProps<typeof SaveButton> & Offers) =>
  past ? (
    <EmptyThen of="records" onNow={past} />
  ) : (
    <Empty title="No records yet">
      <p>
        A record is one thing the software should do. You or your agent write
        it.
      </p>
      <SaveButton {...button}>Write the first record</SaveButton>
    </Empty>
  );
