var extend = require('util')._extend,
    util = require('util'),
    Instance = require('./instance'),
    async = require('async'),
    Q = require('q'),
    RELATIONSHIPS = require('./ormConstants').RELATIONSHIPS,
    FIELD_TYPES = require('./ormConstants').FIELD_TYPES,
    RESERVED_WORDS = require('./ormConstants').RESERVED_WORDS,
    AttributeBuilder = require('./attributeBuilder'),
    _ = require('lodash');

function PrimaryKeyVisitor(){
    var currentPath = [];
    var primaryFields = [];
    this.begin = function(a){
        if (a.fieldPath) {
            currentPath.push(a.fieldPath);
        }
    }

    this.visit = function(a){
        if (a.primaryKey)
        {
            primaryFields.push(currentPath.join('.'));
        }
    };

    this.end = function(a){
        if (a.fieldPath) {
            currentPath.pop(a.fieldPath);
        }
    }

    this.getPrimaryFields = function(){
        return primaryFields;
    }
}

function ORMModel(orm, pack) {
    this._package = pack;
    this.orm = orm;
    this.attributes = [];
    this.inherits = null;
    this.Instance = function () {
        Instance.apply(this, arguments);
    };

    this.getModelName = function(){
        return this._package.name;
    };

    this.getPackage = function(){
        return this._package;
    };

    util.inherits(this.Instance, Instance);
    this.Instance.prototype.Model = this;

    var self = this;

    this.attributes = AttributeBuilder.buildAttributes(this._package.schema);

    this.getTableName = function () {
        return this._package.tableName;
    };

    this.getAttributes = function () {
        return this.attributes;
    };

    this.getSchema = function(){
        return this.getPackage().schema;
    };

    this.getModel = function (name) {
        return this.orm.models[name];
    };

    this.getSelectFilter = function(){
        return this.getPackage().selectFilter;
    }

    this.build = function (values, options, next) {
        if (options === undefined)
        {
            // Builds a blank model
            next = values;
            values = null;
            options = null;
        }
        if (next === undefined){
            next = options;
            options = null;
        }

        values = values || {};
        options = options || {};

        var instance = new this.Instance();
        instance.set(values, options, function(err){
            next(err, instance);
        });
    };

    this.upsert = function(values, options, next){

        if (next === undefined) {
            next = options;
            options = {};
        }
        var self = this;
        this._getConnection(options, function(done){
            self.build(values, options, function(err, instance){
                if (err){
                    return done(err);
                }
                instance.upsert(options, done);
            });
        }, next);

    };


    /**
     * This should be deprecated.  Since we know use a visitor pattern, the finding of an attribute is
     * asynchronous.
     * @param key
     * @returns {*}
     */
    this.getAttribute = function (key) {
        return self.attributes.find(function (item) {
            return item.fieldPath === key;
        });
    };

    this.accept = function(visitor, level , startAttribute, next){
        if (next === undefined)
        {
            next = startAttribute;
            startAttribute = null;
        }

        startAttribute = startAttribute || this.attributes;

        if (!_.isArray(startAttribute))
        {
            startAttribute = [startAttribute];
        }
        async.forEachOfSeries(startAttribute, function (a, index, callback) {
            Q.when(a.accept(visitor, level), function (keepGoing) {
                callback(_.isNil(keepGoing) || keepGoing ? null : 'Stop');
            }, function (err) {
                callback(err);
            });
        }, function(err){
            next(err !== 'Stop' ? err : null);
        });
    }

    this.getAttributeByPath = function(path, next){
        // This should be very light jsonpath-ish
        var self = this;
        var foundAttribute = null;
        async.forEachOfSeries(path.split('.'), function (segment, index, callback) {
            self.accept({
                visit: function (attribute) {
                    if (attribute.fieldPath === segment) {
                        foundAttribute = attribute;
                        return false;
                    }else{
                        foundAttribute = null;
                    }
                }
            },foundAttribute ? 2 : 1, foundAttribute, function(err){
                if (err){
                    return callback(err);
                }
                if (!foundAttribute)
                {
                    return callback(util.format('Attribute: %s not found in model: %s', path, self.getModelName()));
                }
                callback();
            });

        }, function(err){
            next(err, foundAttribute);
        });
    }

    this.getColumn = function (key) {
        var column = null;
        var attribute = self.getAttribute(key);

        if (attribute) {
            column = attribute.column;
        }
        return column;
    };

    this.getInherits = function () {
        return this.inherits;
    };


    this.getKeyForColumn = function (column) {
        var attribute = self.attributes.find(function (item) {
            return item.column === column;
        });
        return attribute && attribute.fieldPath || null;
    };

    /**
     * This is not recommended to use.  There can be multiple primary keys
     * @Deprecated
     * @see getPrimaryKey
     * @returns {*}
     */
    this.findPrimaryKeyAttribute = function () {
        return self.attributes.find(function (item) {
            return item.primaryKey === true;
        });
    };

    this.getPrimaryKey = function () {
        return self.attributes.filter(function (item) {
            return item.primaryKey === true;
        });
    };

    this.getPrimaryKeyFields = function(next){
        var v = new PrimaryKeyVisitor();
        this.accept(v, -1, function(err){
            next(err, v.getPrimaryFields());
        });

    }

    this.create = function (values, options, next) {
        if (next === undefined) {
            next = options;
            options = {};
        }
        var self = this;
        this._getConnection(options, function(done){
            self.build(values, options, function(err, instance){
                if (err){
                    return done(err);
                }

                instance.create(options, done);
            });
        }, next);

    };

    var rawRow = function (record, metadata) {
        var json = {};
        _.forEach(metadata, function (c, idx) {
            if (!_.has(json, c.name)) {
                json[c.name] = record[idx];
            }
        });
        return json;
    };

    /**
     * Resolves an inherited multi-join table reference
     * @param attribute
     * @param parentRecordInstance
     * @param connection
     * @param next
     * @returns {*}
     */
    var resolveInheritedRef = function (attribute, parentRecordInstance, options, next) {
        var relationship = attribute.relationship;

        var target = relationship.target;
        if (!target.oneOf) {
            return next('Unknown inherited schema.  Valid values are: oneOf');
        }
        var discriminator = target.discriminator;
        if (!discriminator) {
            return next('A discriminator value is required for an inherited schema');
        }
        var keyBindings = getForeignKeyBindings(attribute);

        var models = {};

        _.forEach(target.oneOf, function (value, key) {
            var model = self.orm.models[value];
            if (model) {
                models[value] = model;
            }
        });
        // Get the base table name
        var baseModel = null;

        _.forEach(models, function (model) {
            var inherits = model.getInherits();
            var tableName = model.getTableName();
            if (inherits && tableName) {
                var base = inherits.schema;
                if (base) {
                    // Should check to see if the baseModel is the same
                    // and also the join clause is the same
                    if (!baseModel) {
                        baseModel = orm.models[base];
                    }
                }
            }
        });
        if (!baseModel) {
            return next('Base model could not be found for inherited schema');
        }
        // Build a base model query
        var baseKeys = {};
        _.forEach(keyBindings, function(keyBinding){
            var superKeyValue = parentRecordInstance.getValue(keyBinding.source);
            baseKeys[keyBinding.source] = superKeyValue;
        });
        var records = [];
        baseModel.findAll(baseKeys, options, function(err, results){
            async.forEach(results, function(result, cb){
                var discriminatorValue = result[discriminator];
                var subModel = orm.models[target.oneOf[discriminatorValue]];
                if (!subModel)
                {
                    return cb('Submodel for discriminator: ' + discriminatorValue + ' could not be found');
                }
                var inherits = subModel.getInherits();
                if (!inherits){
                    return cb('Submodel inherits could not be found');
                }
                var baseKeyValue = result[inherits.join.base];
                var subKeyField = inherits.join.subclass;
                var subKeys = {};
                subKeys[subKeyField] = baseKeyValue;
                subModel.findOne(subKeys, options, function(err, subResults){

                    if (err){
                        return cb(err);
                    }
                    if (subResults.length === 1)
                    {
                        // Merge them in with the original result
                        records.push(_.extend(result, subResults[0]));
                    }
                    cb();
                });

            }, function(err){
                next(err, records);
            });
        });
    };

    /**
     * Resolves a simple foreign key reference
     * @param attribute
     * @param parentRecordInstance
     * @param connection
     * @param next
     * @returns {*}
     */
    var resolveSimpleReference = function (attribute, parentRecordInstance, options, next) {
        var relationship = attribute.relationship;
        if (!relationship) {
            return next('Relationship is missing for attribute: ' + attribute.fieldPath);
        }
        var keyBindings = getForeignKeyBindings(attribute);

        var childSchema = orm.models[relationship.target];

        if (!childSchema) {
            return next('Child schema not found for: ' + relationship.target);
        }
        var childQuery = {};
        _.forEach(keyBindings, function (keyBinding) {
            childQuery[keyBinding.target] = parentRecordInstance.getValue(keyBinding.source);
        });

        if (attribute.select)
        {
            _.forEach(attribute.select, function(value, key){
                childQuery[key] = value;
            });
        }

        childSchema.findAll(childQuery, options, function (err, results) {
            if (err) {
                return next(err);
            }
            next(err, results);
        });
    };

    var getForeignKeyBindings = function (attribute) {
        var relationship = attribute.relationship;
        var foreignKey = relationship.foreignKey;

        var keys = [];
        if (foreignKey) {
            if (typeof foreignKey === 'object') {
                if (Array.isArray(foreignKey) === false) {
                    foreignKey = [foreignKey];
                }
                _.forEach(foreignKey, function(fk){
                    if (fk.source && fk.target)
                    {
                        keys.push({
                            source: fk.source,
                            target: fk.target
                        });
                    }
                });
            } else {
                var foreignSource = null;
                var foreignTarget = null;
                if (relationship.type === RELATIONSHIPS.BELONGS_TO) {
                    // Belongs to, keys on the declaring attributes field path, not the primary key
                    foreignSource = attribute.fieldPath;
                    foreignTarget = foreignKey;
                } else {
                    var primKey = self.findPrimaryKeyAttribute();
                    if (primKey) {
                        // This is a simple, HAS_MANY/HAS_ONE, where the source key is the primary key
                        foreignSource = primKey.fieldPath;
                        foreignTarget = foreignKey;
                    }
                }
                if (foreignSource && foreignTarget) {
                    keys.push({
                        source: foreignSource,
                        target: foreignTarget
                    });
                }
            }

        }

        return keys;
    };

    var resolveReference = function (attribute, recordInstance, options, next) {
        var relationship = attribute.relationship;

        if (!relationship) {
            return next('Relationship not found for attribute: ' + attribute.fieldPath);
        }
        var tasks = [];
        var target = relationship.target;
        if (typeof target === 'object') {
            tasks.push(function(cb){
                resolveInheritedRef(attribute, recordInstance, options, cb);
            });
        } else {
            tasks.push(function(cb){
                resolveSimpleReference(attribute, recordInstance, options, cb);
            });
        }
        async.series(tasks, function(err, results){
            if (err) {
                return next(err);
            }
            var refValue = results[0];
            if (relationship.type === RELATIONSHIPS.HAS_ONE) {
                refValue = refValue[0];
            }
            recordInstance.setValue(attribute.fieldPath, refValue);
            next(null, recordInstance);
        });
    };

    this.getColumnList = function(attributes){
        if (!attributes)
        {
            attributes = this.attributes;
        }
        var columns = [];
        var self = this;
        _.forEach(attributes, function(a){
            if (a.column)
            {
                columns.push(a.column);
            }
            if (a.attributes)
            {
                columns = columns.concat(self.getColumnList(a.attributes));
            }
        });
        return _.uniq(columns);
    }

    this._resolveOrderAttribute = function(order, tableName){
        var column = this.getColumn(order.field);
        if (column)
        {
            var clone = _.clone(order);
            var table = clone.table || this.getTableName();
            clone.field = util.format('%s.%s', table, column);
            return clone;
        }
        return null;
    }

    /**
     * Takes a query field and resolves the field to a column name, and translate the value if needed
     * @param tableName
     * @param field
     * @param value
     * @param next
     * @private
     */
    this._resolveQueryFieldAndValue = function(tableName, field, value, next){
        var self = this;
        this.getAttributeByPath(field, function(err, found){
            if (err){
                return next(err);
            }
            if (!found) {
                return next(util.format('Attribute not found at path: %s, for model: %s', field, self.getModelName()));
            }
            var column = found.column;
            if (!column)
            {
                return next();
            }
            var valueToQuery = value;
            if (typeof found.queryTranslator === 'function') {
                if (_.isObject(valueToQuery)) {
                    // We have an operator/operand
                    _.forEach(valueToQuery, function (value, key) {
                        valueToQuery[key] = found.queryTranslator(value);
                    });
                } else {
                    valueToQuery = found.queryTranslator(value);
                }

            }
            next(null, tableName + '.' + column, valueToQuery);
        })
    }

    this._resolveQueryFields = function(tableName, keys, next){
        var self = this;
        if (_.isArray(keys)){
            async.eachSeries(keys, function(key, callback){
                self._resolveQueryFields(tableName, key, callback);
            }, next);
        }else{
            async.eachOfSeries(keys, function(value, key, callback) {
                if (key === '$and' || key === '$or') {
                    self._resolveQueryFields(tableName, value, callback);
                }else {
                    self._resolveQueryFieldAndValue(tableName, key, value, function (err, column, valueToQuery) {
                        if (err) {
                            return callback(err);
                        }
                        if (!column)
                        {
                            return callback('Column mapping not found for field: ' + key + ', Table: ' + tableName);
                        }
                        delete keys[key];
                        if (column) {
                            keys[column] = valueToQuery;
                        }
                        callback();
                    });
                }
            }, next);
        }

    }

    this._generateQueryFromKeys = function(query, options, tableName, next){
        query = _.cloneDeep(query);
        if (next === undefined){
            next = tableName;
            tableName = null;
        }
        tableName = tableName || this.getTableName();

        var resolvedQueryObj = {
            where: {}
        };
        var keys = _.omit(query, RESERVED_WORDS);
        var reserved = _.pick(query, RESERVED_WORDS);
        if (options.maxRows) {
            resolvedQueryObj.maxRows = options.maxRows;
        }
        var self = this;
        this._resolveQueryFields(tableName, keys, function(err){
            if (err){
                return next(err);
            }
            resolvedQueryObj.where = keys;
            if (err){
                return next(err);
            }
            _.forEach(reserved, function(value, key){
                if (key === 'order')
                {
                    var clonedOrder = [];
                    if (!_.isArray(value))
                    {
                        value = [value];
                    }
                    _.forEach(value, function(o){
                        var resolved = self._resolveOrderAttribute(o, tableName);
                        if (resolved)
                        {
                            clonedOrder.push(resolved);
                        }
                    });
                    if (clonedOrder.length > 0) {
                        resolvedQueryObj[key] = clonedOrder;
                    }
                }
            });
            var pkg = self.getPackage();
            if (pkg.multipart)
            {
                var joins = [];
                _.forEach(pkg.multipart, function(part){
                    var joinModel = self.orm.getModel(part.model);
                    if (!joinModel)
                    {
                        return next('Join model: ' + part.model + ', not found');
                    }
                    var rightTableName = joinModel.getTableName();
                    var leftTableName = self.getTableName();
                    var joinType = part.joinType || 'inner';
                    var on = [];
                    _.forEach(part.keys, function(key){
                        var source = null;
                        var target = null;
                        var leftCol = null;
                        var rightCol = null;
                        if (_.isObject(key))
                        {
                            source = key.source;
                            target = key.target;
                        }else if (_.isString(key)){
                            source = target = key;
                        }
                        if (source && target){
                            leftCol = self.getColumn(source);
                            rightCol = joinModel.getColumn(target);
                            on.push({left : leftCol , right : rightCol});
                        }
                    })
                    joins.push({
                        joinType : joinType,
                        rightTable : rightTableName,
                        leftTable : leftTableName,
                        on : on
                    });
                });
                resolvedQueryObj.join = joins;
            }
            next(null, resolvedQueryObj);
        });

    }

    this._convertResultSet = function(options, results, next){
        var self = this;
        var records = [];
        async.eachSeries(results.rows, function (row, callback) {
            self.build(rawRow(row, results.metaData), {raw: true}, function(err, instance){
                if (err){
                    return callback(err);
                }
                // Go through any references, and resolve them
                async.eachSeries(self.attributes, function (attribute, cb) {
                    if (attribute.type === FIELD_TYPES.OBJECT)
                    {
                        var relationship = attribute.relationship;
                        if (!relationship || attribute.primaryKey) {
                            return cb();
                        }
                        resolveReference(attribute, instance, options, cb);
                    }else{
                        cb();
                    }

                }, function (err) {
                    if (err) {
                        return callback(err);
                    }
                    if (options.returnAsModel)
                    {
                        records.push(instance);
                        return callback();
                    }
                    instance.toJson(options, function(err, json){
                        if (err){
                            return callback(err);
                        }
                        records.push(json);
                        callback();
                    });
                });
            });
        }, function (err) {
            next(err, records);
        });
    }

    this.findAll = function (query, options, resultSetHandler, next) {
        var self = this;
        if (arguments.length === 2)
        {
            next = options;
            options = null;
            resultSetHandler = null;
        }
        if (arguments.length === 3)
        {
            next = resultSetHandler;
            if (_.isObject(options))
            {
                resultSetHandler = null;
            }
            if (_.isFunction(options))
            {
                resultSetHandler = options;
                options = null;
            }
        }

        options = options || {};
        this._getConnection(options, function(done){
            self._generateQueryFromKeys(query, options, function(err, ormQuery){
                if (err){
                    return done(err);
                }
                if (!options.connection) {
                    return done('Database connection does not exist');
                }

                if (resultSetHandler) {
                    ormQuery.fetchPagesize = _.get(self, 'orm.options.fetchPagesize',300);
                    ormQuery.resultSetHandler = {
                        onPageFetched : function(page, pageDone, metadata){
                            self._convertResultSet(options, {rows : page, metaData : metadata}, function(err, models){
                                if (err){
                                    return pageDone(err);
                                }
                                resultSetHandler(models, pageDone);
                            });
                        }
                    }
                }

                options.connection.select(self.getTableName(), ormQuery, function (err, results) {
                    if (err) {
                        return done(err);
                    }
                    if (resultSetHandler)
                    {
                        return done();
                    }
                    self._convertResultSet(options, results, done);

                });
            });
        }, next);
    };

    this.findOne = function (query, options, next) {
        if (next === undefined)
        {
            next = options;
            options = null;
        }
        options = options || {};
        this.findAll(query, options, function (err, records) {
            if (err) {
                return next(err);
            }
            next(null, records);
        });

    };

    /**
     * Ensures that an operation has a connection before proceeding.
     * @param fn
     * @param options
     * @param next
     * @private
     */

    this._getConnection = function(options, startExeCallback, finished){
        if (_.isNil(options))
        {
            throw new Error('Options parameter cannot be null');
        }
        if (!_.isObject(options))
        {
            throw new Error('Options must be an object.  Type: ' + typeof options);
        }
        if (!options.connection) {
            self.orm.runWithConnection(function (connection, done) {
                options.connection = connection;
                startExeCallback(done);
            }, finished);
        } else {
            startExeCallback(finished);
        }
    };

    this._filterPrimaryKeyFields = function(document, next){
        var keys = {};
        this.getPrimaryKeyFields(function(err, fields){
            if (err){
                return next(err);
            }

            _.forEach(fields, function(field){
                keys[field] = _.get(document, field);
            });
            next(null, keys);
        });
    }

    /**
     * Responsble for actually deleting model.  If this schema defines a cascading delete,
     * then it's dependents are calculated and deleted within the same transaction.
     * @param keys
     * @param options
     * @param next
     * @private
     */
    this.delete = function(keys, options, next){
        if (next === undefined)
        {
            next = options;
            options = null;
        }
        options = options || {};

        var self = this;

        this._filterPrimaryKeyFields(keys, function(err, filtered){
            if (err){
                return next(err);
            }
            options.returnAsModel = true;
            self._getConnection(options, function(done){
                self.findOne(filtered, options ,function(err, results){
                    if (err){
                        return done(err);
                    }
                    if (results.length === 0){

                        return done(util.format('Record not found for query: %s', keys));
                    }
                    if (results.length > 1){
                        return done(util.format('Too many records: %s, found for query: %s', results.length, keys));
                    }
                    results[0].delete(options, done);
                });
            }, next);
        });
    };

    this.deleteMany = function(keys, options, next){
        var self = this;
        if (next === undefined)
        {
            next = options;
            options = null;
        }
        options = options || {};

        this._getConnection(options, function(done) {
            self._generateQueryFromKeys(keys, options, function (err, query) {
                if (err) {
                    return done(err);
                }
                options.connection.delete(self.getTableName(), query, done);
            })
        }, next);
    }

    this.deleteAll = function(next){
        var self = this;
        var options = {};
        this._getConnection(options, function(done){
            options.connection.truncate(self.getTableName(), done);
        }, next);
    }

    /**
     * This pessimistically locks a record from being updated.  This may not be supported on all
     * providers.
     * @param query
     * @param options
     * @param next
     */
    this.lock = function(keys, options, next){
        var self = this;
        if (next === undefined)
        {
            next = options;
            options = null;
        }
        options = options || {};
        this._generateQueryFromKeys(keys, options, this.getTableName(), function(err, query){
            self._getConnection(options, function(done){
                options.connection.lock(self.getTableName(), query, function(){
                    done();
                });
            }, next);
        });

    }

    this.exists = function(document, options, next){
        if (next === undefined){
            next = options;
            options = null;
        }
        options = options || {};
        this.build(document, options, function(err, instance){
            if (err){
                return next(err);
            }
            instance.find(options, function(err, found){
                if (err){
                    return next(err);
                }
                next(null, !_.isNil(found));
            });
        });
    }

    this.convertNativeColumnsToModelColumns = function(keys){
        var converted = {};
        var self = this;
        _.forEach(keys, function(value, key){
            var column = self.getKeyForColumn(_.last(key.split('.')));
            if (column)
            {
                converted[column] = value;
            }
        });
        return converted;
    }

    this.getSelectFilterAsNative = function(next){
        var filter = this.getSelectFilter();
        if (!filter)
        {
            return next();
        }
        var clone = _.cloneDeep(filter);
        this._resolveQueryFields(this.getTableName(), clone, function(err, result){
            next(err, clone);
        });
    }

    var firstLevelPaths = null;

    this.getFirstLevelPaths = function(){
        var self = this;
        if (!firstLevelPaths) {
            firstLevelPaths = [];
            _.forEach(this.attributes, function (a) {
                if (a.fieldPath) {
                    firstLevelPaths.push(a.fieldPath);
                }
            });
            // Add in any multipart attributes, they would be considered first level
            var multipart = this.getPackage().multipart;
            if (multipart)
            {
                _.forEach(multipart, function(part){
                    var modelPart = self.getModel(part.model);
                    if (modelPart)
                    {
                        firstLevelPaths = firstLevelPaths.concat(modelPart.getFirstLevelPaths());
                    }
                });
            }
            firstLevelPaths = _.uniq(firstLevelPaths);
        }
        return firstLevelPaths;
    }

    this.count = function(keys, options, next){
        var self = this;
        if (options === undefined)
        {
            next = keys;
            options = null;
            keys = null;
        }
        if (next === undefined)
        {
            next = options;
            options = null;
        }
        keys = keys || {};
        options = options || {};
        this._generateQueryFromKeys(keys, options, this.getTableName(), function(err, query){
            if (err){
                return next(err);
            }
            self._getConnection(options, function(done){
                query.attributes = 'Count(*)';
                options.connection.select(self.getTableName(), query, function(err, results){
                    if (err){
                        return done(err);
                    }
                    var length = -1;
                    if (results.rows.length === 1)
                    {
                        length = results.rows[0][0];
                    }
                    done(null, parseInt(length));
                });
            }, next);
        });
    }
}

module.exports = ORMModel;