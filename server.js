
import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import db from "./database.js";

const app = express();

// Hosting port or local development port
const PORT = process.env.PORT || 3000;

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Middleware
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

// Helpers
function validNumber(value) {
    return value !== "" &&
        value !== null &&
        value !== undefined &&
        Number.isFinite(Number(value)) &&
        Number(value) >= 0;
}

function validateProduct(data) {
    if (
        !data.name ||
        typeof data.name !== "string" ||
        !data.name.trim()
    ) {
        return "Product name is required.";
    }

    for (const field of [
        "cost_price",
        "selling_price",
        "stock",
        "low_stock_limit"
    ]) {
        if (!validNumber(data[field])) {
            return `Invalid ${field}.`;
        }
    }

    return null;
}

function getProduct(id) {
    return db.prepare(
        "SELECT * FROM products WHERE id = ?"
    ).get(id);
}

// Server status
app.get("/api/status", (req, res) => {
    res.json({
        success: true,
        message: "Hansani Stores POS is running"
    });
});

// Dashboard summary
app.get("/api/dashboard", (req, res) => {
    try {
        const products = db.prepare(`
            SELECT
                COUNT(*) AS total,
                SUM(
                    CASE
                        WHEN stock <= low_stock_limit THEN 1
                        ELSE 0
                    END
                ) AS low_stock
            FROM products
        `).get();

        const sales = db.prepare(`
            SELECT
                COALESCE(SUM(total), 0) AS today_sales,
                COUNT(*) AS today_transactions
            FROM sales
            WHERE date(created_at, 'localtime') =
                  date('now', 'localtime')
        `).get();

        const profit = db.prepare(`
            SELECT
                COALESCE(
                    SUM(
                        (si.unit_price - si.unit_cost) * si.quantity
                    ),
                    0
                ) AS today_profit
            FROM sale_items si
            JOIN sales s ON s.id = si.sale_id
            WHERE date(s.created_at, 'localtime') =
                  date('now', 'localtime')
        `).get();

        const expenses = db.prepare(`
            SELECT
                COALESCE(SUM(amount), 0) AS today_expenses
            FROM expenses
            WHERE date(created_at, 'localtime') =
                  date('now', 'localtime')
        `).get();

        const netProfit =
            profit.today_profit - expenses.today_expenses;

        res.json({
            totalProducts: products.total || 0,
            lowStock: products.low_stock || 0,
            todaySales: sales.today_sales || 0,
            todayTransactions: sales.today_transactions || 0,
            todayProfit: netProfit || 0
        });

    } catch (error) {
        console.error("Dashboard Error:", error);
        res.status(500).json({
            error: "Dashboard load failed."
        });
    }
});

// Reports API
app.get("/api/reports", (req, res) => {
    try {
        const { startDate, endDate } = req.query;

        function validDate(value) {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "")) {
                return false;
            }

            const date = new Date(value + "T00:00:00Z");

            return !Number.isNaN(date.getTime()) &&
                date.toISOString().slice(0, 10) === value;
        }

        if (
            !validDate(startDate) ||
            !validDate(endDate) ||
            startDate > endDate
        ) {
            return res.status(400).json({
                error: "Invalid date range."
            });
        }

        const sales = db.prepare(`
            SELECT
                COALESCE(SUM(total), 0) AS total_sales,
                COUNT(*) AS total_transactions
            FROM sales
            WHERE date(created_at, 'localtime')
                BETWEEN ? AND ?
        `).get(startDate, endDate);

        const profit = db.prepare(`
            SELECT
                COALESCE(
                    SUM(
                        (si.unit_price - si.unit_cost) * si.quantity
                    ),
                    0
                ) AS gross_profit
            FROM sale_items si
            JOIN sales s ON s.id = si.sale_id
            WHERE date(s.created_at, 'localtime')
                BETWEEN ? AND ?
        `).get(startDate, endDate);

        const expenses = db.prepare(`
            SELECT
                COALESCE(SUM(amount), 0) AS total_expenses
            FROM expenses
            WHERE date(created_at, 'localtime')
                BETWEEN ? AND ?
        `).get(startDate, endDate);

        res.json({
            totalSales: sales.total_sales,
            totalTransactions: sales.total_transactions,
            totalExpenses: expenses.total_expenses,
            netProfit:
                profit.gross_profit - expenses.total_expenses
        });

    } catch (error) {
        console.error("Reports Error:", error);
        res.status(500).json({
            error: "Reports load failed."
        });
    }
});

// GET SALES HISTORY
app.get("/api/sales", (req, res) => {
    try {
        const sales = db.prepare(`
            SELECT
                id,
                invoice_number,
                subtotal,
                discount,
                total,
                payment_method,
                paid_amount,
                change_amount,
                created_at
            FROM sales
            ORDER BY id DESC
        `).all();

        res.json(sales);

    } catch (error) {
        console.error("Sales History Error:", error);
        res.status(500).json({
            error: "Failed to load sales history."
        });
    }
});

// GET SINGLE SALE DETAILS
app.get("/api/sales/:id", (req, res) => {
    try {
        const sale = db.prepare(`
            SELECT *
            FROM sales
            WHERE id = ?
        `).get(req.params.id);

        if (!sale) {
            return res.status(404).json({
                error: "Bill not found."
            });
        }

        const items = db.prepare(`
            SELECT *
            FROM sale_items
            WHERE sale_id = ?
        `).all(sale.id);

        res.json({
            ...sale,
            items
        });

    } catch (error) {
        console.error("Sale Details Error:", error);
        res.status(500).json({
            error: "Failed to load bill."
        });
    }
});

// GET EXPENSES
app.get("/api/expenses", (req, res) => {
    try {
        const expenses = db.prepare(`
            SELECT
                id,
                description,
                amount,
                created_at
            FROM expenses
            ORDER BY id DESC
        `).all();

        res.json(expenses);

    } catch (error) {
        console.error("Expenses Error:", error);
        res.status(500).json({
            error: "Failed to load expenses."
        });
    }
});

// ADD EXPENSE
app.post("/api/expenses", (req, res) => {
    try {
        const { description, amount } = req.body;

        if (
            typeof description !== "string" ||
            !description.trim()
        ) {
            return res.status(400).json({
                error: "Expense description is required."
            });
        }

        if (!validNumber(amount) || Number(amount) <= 0) {
            return res.status(400).json({
                error: "Enter a valid expense amount."
            });
        }

        const result = db.prepare(`
            INSERT INTO expenses (description, amount)
            VALUES (?, ?)
        `).run(
            description.trim(),
            Number(amount)
        );

        res.status(201).json({
            success: true,
            expenseId: result.lastInsertRowid,
            message: "Expense added successfully."
        });

    } catch (error) {
        console.error("Add Expense Error:", error);
        res.status(500).json({
            error: "Expense could not be added."
        });
    }
});

// DELETE EXPENSE
app.delete("/api/expenses/:id", (req, res) => {
    try {
        const id = Number(req.params.id);

        if (!Number.isInteger(id) || id <= 0) {
            return res.status(400).json({
                error: "Invalid expense ID."
            });
        }

        const result = db.prepare(`
            DELETE FROM expenses
            WHERE id = ?
        `).run(id);

        if (result.changes === 0) {
            return res.status(404).json({
                error: "Expense not found."
            });
        }

        res.json({
            success: true,
            message: "Expense deleted successfully."
        });

    } catch (error) {
        console.error("Delete Expense Error:", error);
        res.status(500).json({
            error: "Expense could not be deleted."
        });
    }
});

// GET SETTINGS
app.get("/api/settings", (req, res) => {
    try {
        const rows = db.prepare(`
            SELECT key, value FROM settings
        `).all();

        const settings = {};

        rows.forEach(row => {
            settings[row.key] = row.value;
        });

        res.json({
            shopName: settings.shopName || "හංසනී ස්ටෝර්ස්",
            shopAddress: settings.shopAddress || "තුඹකරවිලගම, දඹුල්ල",
            shopPhone: settings.shopPhone || "0751150234"
        });

    } catch (error) {
        console.error("Settings Error:", error);
        res.status(500).json({
            error: "Settings load failed."
        });
    }
});

// SAVE SETTINGS
app.put("/api/settings", (req, res) => {
    try {
        const {
            shopName,
            shopAddress,
            shopPhone
        } = req.body;

        if (
            typeof shopName !== "string" ||
            typeof shopAddress !== "string" ||
            typeof shopPhone !== "string"
        ) {
            return res.status(400).json({
                error: "Invalid settings."
            });
        }

        const save = db.prepare(`
            INSERT INTO settings (key, value)
            VALUES (?, ?)
            ON CONFLICT(key)
            DO UPDATE SET value = excluded.value
        `);

        const transaction = db.transaction(() => {
            save.run(
                "shopName",
                shopName.trim() || "හංසනී ස්ටෝර්ස්"
            );

            save.run(
                "shopAddress",
                shopAddress.trim() || "තුඹකරවිලගම, දඹුල්ල"
            );

            save.run(
                "shopPhone",
                shopPhone.trim() || "0751150234"
            );
        });

        transaction();

        res.json({
            success: true
        });

    } catch (error) {
        console.error("Save Settings Error:", error);
        res.status(500).json({
            error: "Settings save failed."
        });
    }
});

// GET PRODUCTS
app.get("/api/products", (req, res) => {
    try {
        const products = db.prepare(`
            SELECT *
            FROM products
            ORDER BY name COLLATE NOCASE
        `).all();

        res.json(products);

    } catch (error) {
        console.error("Products Error:", error);
        res.status(500).json({
            error: "Products load failed."
        });
    }
});

// ADD PRODUCT
app.post("/api/products", (req, res) => {
    try {
        const error = validateProduct(req.body);

        if (error) {
            return res.status(400).json({ error });
        }

        const {
            barcode,
            name,
            cost_price,
            selling_price,
            stock,
            low_stock_limit
        } = req.body;

        const addProduct = db.transaction(() => {
            const result = db.prepare(`
                INSERT INTO products
                (
                    barcode,
                    name,
                    cost_price,
                    selling_price,
                    stock,
                    low_stock_limit
                )
                VALUES (?, ?, ?, ?, ?, ?)
            `).run(
                barcode?.trim() || null,
                name.trim(),
                Number(cost_price),
                Number(selling_price),
                Number(stock),
                Number(low_stock_limit)
            );

            if (Number(stock) > 0) {
                db.prepare(`
                    INSERT INTO stock_movements
                    (
                        product_id,
                        quantity,
                        movement_type,
                        note
                    )
                    VALUES (?, ?, 'opening', 'Opening stock')
                `).run(
                    result.lastInsertRowid,
                    Number(stock)
                );
            }

            return result.lastInsertRowid;
        });

        const productId = addProduct();

        res.status(201).json({
            success: true,
            message: "Product added.",
            productId
        });

    } catch (error) {
        console.error("Add Product Error:", error);

        if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
            return res.status(409).json({
                error: "This barcode already exists."
            });
        }

        res.status(500).json({
            error: "Product could not be added."
        });
    }
});

// EDIT PRODUCT
app.put("/api/products/:id", (req, res) => {
    try {
        const id = Number(req.params.id);

        if (!Number.isInteger(id) || id <= 0) {
            return res.status(400).json({
                error: "Invalid product ID."
            });
        }

        const product = getProduct(id);

        if (!product) {
            return res.status(404).json({
                error: "Product not found."
            });
        }

        const error = validateProduct(req.body);

        if (error) {
            return res.status(400).json({ error });
        }

        if (Number(req.body.stock) !== product.stock) {
            return res.status(400).json({
                error: "Use Stock Update to change stock."
            });
        }

        db.prepare(`
            UPDATE products
            SET
                barcode = ?,
                name = ?,
                cost_price = ?,
                selling_price = ?,
                low_stock_limit = ?
            WHERE id = ?
        `).run(
            req.body.barcode?.trim() || null,
            req.body.name.trim(),
            Number(req.body.cost_price),
            Number(req.body.selling_price),
            Number(req.body.low_stock_limit),
            id
        );

        res.json({
            success: true,
            message: "Product updated."
        });

    } catch (error) {
        console.error("Edit Product Error:", error);

        if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
            return res.status(409).json({
                error: "This barcode already exists."
            });
        }

        res.status(500).json({
            error: "Product update failed."
        });
    }
});

// UPDATE STOCK
app.patch("/api/products/:id/stock", (req, res) => {
    try {
        const id = Number(req.params.id);
        const { newStock, note } = req.body;

        if (!Number.isInteger(id) || id <= 0) {
            return res.status(400).json({
                error: "Invalid product ID."
            });
        }

        if (!validNumber(newStock)) {
            return res.status(400).json({
                error: "Enter a valid stock quantity."
            });
        }

        const product = getProduct(id);

        if (!product) {
            return res.status(404).json({
                error: "Product not found."
            });
        }

        const difference = Number(newStock) - product.stock;

        const updateStock = db.transaction(() => {
            db.prepare(`
                UPDATE products
                SET stock = ?
                WHERE id = ?
            `).run(Number(newStock), id);

            if (difference !== 0) {
                db.prepare(`
                    INSERT INTO stock_movements
                    (
                        product_id,
                        quantity,
                        movement_type,
                        note
                    )
                    VALUES (?, ?, 'adjustment', ?)
                `).run(
                    id,
                    difference,
                    typeof note === "string" && note.trim()
                        ? note.trim()
                        : "Stock adjustment"
                );
            }
        });

        updateStock();

        res.json({
            success: true,
            stock: Number(newStock)
        });

    } catch (error) {
        console.error("Stock Update Error:", error);
        res.status(500).json({
            error: "Stock update failed."
        });
    }
});

// DELETE PRODUCT ONLY IF IT HAS NO HISTORY
app.delete("/api/products/:id", (req, res) => {
    try {
        const id = Number(req.params.id);

        if (!Number.isInteger(id) || id <= 0) {
            return res.status(400).json({
                error: "Invalid product ID."
            });
        }

        if (!getProduct(id)) {
            return res.status(404).json({
                error: "Product not found."
            });
        }

        const sold = db.prepare(`
            SELECT COUNT(*) AS count
            FROM sale_items
            WHERE product_id = ?
        `).get(id).count;

        const movements = db.prepare(`
            SELECT COUNT(*) AS count
            FROM stock_movements
            WHERE product_id = ?
        `).get(id).count;

        if (sold || movements) {
            return res.status(409).json({
                error: "This product has history and cannot be deleted."
            });
        }

        db.prepare(`
            DELETE FROM products
            WHERE id = ?
        `).run(id);

        res.json({
            success: true
        });

    } catch (error) {
        console.error("Delete Product Error:", error);
        res.status(500).json({
            error: "Product deletion failed."
        });
    }
});

// CREATE A SALE
app.post("/api/sales", (req, res) => {
    try {
        const {
            items,
            discount,
            payment_method,
            paid_amount
        } = req.body;

        if (!Array.isArray(items) || items.length === 0) {
            return res.status(400).json({
                error: "Bill is empty."
            });
        }

        if (
            !validNumber(discount) ||
            !validNumber(paid_amount)
        ) {
            return res.status(400).json({
                error: "Invalid payment or discount."
            });
        }

        if (!["cash", "card", "other"].includes(payment_method)) {
            return res.status(400).json({
                error: "Invalid payment method."
            });
        }

        const saleItems = [];
        let subtotal = 0;

        // Validate every item using current database prices and stock.
        for (const item of items) {
            const id = Number(item.product_id);
            const quantity = Number(item.quantity);

            if (
                !Number.isInteger(id) ||
                id <= 0 ||
                !Number.isFinite(quantity) ||
                quantity <= 0
            ) {
                return res.status(400).json({
                    error: "Invalid product or quantity."
                });
            }

            const product = getProduct(id);

            if (!product) {
                return res.status(404).json({
                    error: "A product in this bill was not found."
                });
            }

            if (product.stock < quantity) {
                return res.status(400).json({
                    error: `Not enough stock for ${product.name}. Available: ${product.stock}`
                });
            }

            const lineTotal = product.selling_price * quantity;
            subtotal += lineTotal;

            saleItems.push({
                product,
                quantity,
                lineTotal
            });
        }

        const discountValue = Number(discount);

        const total = Math.round(
            (subtotal - discountValue) * 100
        ) / 100;

        const paid = Number(paid_amount);

        if (discountValue > subtotal) {
            return res.status(400).json({
                error: "Discount cannot exceed subtotal."
            });
        }

        if (paid < total) {
            return res.status(400).json({
                error: "Paid amount is not enough."
            });
        }

        const change = Math.round(
            (paid - total) * 100
        ) / 100;

        const invoiceNumber =
            "HS-" +
            Date.now() +
            "-" +
            Math.floor(Math.random() * 1000);

        // Save sale, items and stock changes as one transaction.
        const saveSale = db.transaction(() => {
            const saleResult = db.prepare(`
                INSERT INTO sales
                (
                    invoice_number,
                    subtotal,
                    discount,
                    total,
                    payment_method,
                    paid_amount,
                    change_amount
                )
                VALUES (?, ?, ?, ?, ?, ?, ?)
            `).run(
                invoiceNumber,
                subtotal,
                discountValue,
                total,
                payment_method,
                paid,
                change
            );

            const saleId = saleResult.lastInsertRowid;

            const insertItem = db.prepare(`
                INSERT INTO sale_items
                (
                    sale_id,
                    product_id,
                    product_name,
                    quantity,
                    unit_cost,
                    unit_price,
                    total
                )
                VALUES (?, ?, ?, ?, ?, ?, ?)
            `);

            const updateStock = db.prepare(`
                UPDATE products
                SET stock = stock - ?
                WHERE id = ?
            `);

            const insertMovement = db.prepare(`
                INSERT INTO stock_movements
                (
                    product_id,
                    quantity,
                    movement_type,
                    note
                )
                VALUES (?, ?, 'sale', ?)
            `);

            for (const item of saleItems) {
                insertItem.run(
                    saleId,
                    item.product.id,
                    item.product.name,
                    item.quantity,
                    item.product.cost_price,
                    item.product.selling_price,
                    item.lineTotal
                );

                updateStock.run(
                    item.quantity,
                    item.product.id
                );

                insertMovement.run(
                    item.product.id,
                    -item.quantity,
                    `Sale ${invoiceNumber}`
                );
            }

            return saleId;
        });

        const saleId = saveSale();

        res.status(201).json({
            success: true,
            saleId,
            invoiceNumber,
            subtotal,
            discount: discountValue,
            total,
            paid,
            change
        });

    } catch (error) {
        console.error("Create Sale Error:", error);
        res.status(500).json({
            error: "Sale could not be saved."
        });
    }
});

// START SERVER
app.listen(PORT, "0.0.0.0", () => {
    console.log("--------------------------------");
    console.log("Hansani Stores POS");
    console.log(`Server running on port ${PORT}`);
    console.log("--------------------------------");
});
