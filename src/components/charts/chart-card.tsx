"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

export interface ChartTable {
  columns: string[];
  /** One row per category. The first cell is the row's heading. */
  rows: string[][];
}

export interface ChartCardProps {
  title: string;
  description: string;
  /** The same data as the chart, for the table view */
  table: ChartTable;
  /** True when there is nothing to plot. Shows a message in place of the chart. */
  isEmpty?: boolean;
  children: React.ReactNode;
}

/**
 * Frame for one chart: a title, what it shows, the chart, and a switch to
 * read the same numbers as a table.
 */
export function ChartCard({
  title,
  description,
  table,
  isEmpty = false,
  children,
}: ChartCardProps) {
  const [showTable, setShowTable] = React.useState(false);
  const tableId = React.useId();

  return (
    // min-w-0 lets the card shrink below its chart inside a grid
    <Card className="min-w-0">
      <CardHeader>
        <div className="flex items-start justify-between gap-4">
          <div>
            <CardTitle className="text-base">
              <h3>{title}</h3>
            </CardTitle>
            <CardDescription className="mt-1">{description}</CardDescription>
          </div>
          {!isEmpty && (
            <Button
              variant="outline"
              size="sm"
              aria-expanded={showTable}
              aria-controls={tableId}
              aria-label={`${showTable ? "Show chart" : "Show table"} for ${title}`}
              onClick={() => setShowTable((shown) => !shown)}
            >
              {showTable ? "Chart" : "Table"}
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="min-w-0">
        {isEmpty ? (
          <p className="py-16 text-center text-sm text-muted-foreground">
            No data for these weeks.
          </p>
        ) : showTable ? (
          <Table id={tableId}>
            <TableCaption className="sr-only">{title}</TableCaption>
            <TableHeader>
              <TableRow>
                {table.columns.map((column, index) => (
                  <TableHead
                    key={column}
                    scope="col"
                    className={index === 0 ? undefined : "text-right"}
                  >
                    {column}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {table.rows.map(([heading, ...cells]) => (
                <TableRow key={heading}>
                  <TableHead scope="row" className="font-normal">
                    {heading}
                  </TableHead>
                  {cells.map((cell, index) => (
                    <TableCell
                      key={table.columns[index + 1]}
                      className="text-right tabular-nums"
                    >
                      {cell}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          children
        )}
      </CardContent>
    </Card>
  );
}
